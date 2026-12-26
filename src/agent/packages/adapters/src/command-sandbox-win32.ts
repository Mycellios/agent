import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import koffi from "koffi";

/**
 * Windows half of the command sandbox (specs/agent-command-sandbox/spec.md).
 *
 * The command wrapper already waits, inside its kill-on-close Job Object, until Desktop sends
 * the command over a private pipe. Desktop waits for the wrapper to initialize before lowering its
 * token to Low mandatory integrity and sending the command, so all descendants inherit that token.
 * Windows then refuses their writes to anything with the default (Medium) label: the user's
 * profile, documents, registry and other processes. The folders a command may write carry an
 * inheritable Low label ("ACL-based allowlist"). Reads and network access are not restricted.
 */

const LOW_INTEGRITY_SID = "S-1-16-4096";
const SE_GROUP_INTEGRITY = 0x20;
const TOKEN_INTEGRITY_LEVEL = 25;
const PROCESS_QUERY_INFORMATION = 0x0400;
const TOKEN_QUERY = 0x0008;
const TOKEN_ADJUST_DEFAULT = 0x0080;
const SE_FILE_OBJECT = 1;
const LABEL_SECURITY_INFORMATION = 0x10;
const SDDL_REVISION_1 = 1;
/** Inheritable Low label that forbids writes from below it (No-Write-Up). */
const LOW_LABEL_SDDL = "S:(ML;OICI;NW;;;LW)";
/** Restores the default behavior explicitly: Medium, the level of ordinary unlabeled files. */
const MEDIUM_LABEL_SDDL = "S:(ML;OICI;NW;;;ME)";

let api: ReturnType<typeof loadApi> | undefined;
function loadApi() {
  const kernel = koffi.load("kernel32.dll");
  const advapi = koffi.load("advapi32.dll");
  // Anonymous types avoid Koffi's process-global name registry across independent bundles.
  const label = koffi.struct({ Sid: "void *", Attributes: "uint32_t" });
  return {
    label,
    openProcess: kernel.func("void * __stdcall OpenProcess(uint32_t, int, uint32_t)"),
    closeHandle: kernel.func("int __stdcall CloseHandle(void *)"),
    lastError: kernel.func("uint32_t __stdcall GetLastError()"),
    localFree: kernel.func("void * __stdcall LocalFree(void *)"),
    openProcessToken: advapi.func("int __stdcall OpenProcessToken(void *, uint32_t, _Out_ void **)"),
    stringToSid: advapi.func("int __stdcall ConvertStringSidToSidW(const char16_t *, _Out_ void **)"),
    sidLength: advapi.func("uint32_t __stdcall GetLengthSid(void *)"),
    setTokenInformation: advapi.func("int __stdcall SetTokenInformation(void *, int, _In_ void *, uint32_t)"),
    stringToDescriptor: advapi.func(
      "int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(const char16_t *, uint32_t, _Out_ void **, void *)",
    ),
    descriptorToString: advapi.func(
      "int __stdcall ConvertSecurityDescriptorToStringSecurityDescriptorW(void *, uint32_t, uint32_t, _Out_ void **, void *)",
    ),
    descriptorSacl: advapi.func(
      "int __stdcall GetSecurityDescriptorSacl(void *, _Out_ int *, _Out_ void **, _Out_ int *)",
    ),
    setNamedSecurity: advapi.func(
      "uint32_t __stdcall SetNamedSecurityInfoW(const char16_t *, int, uint32_t, void *, void *, void *, void *)",
    ),
    getNamedSecurity: advapi.func(
      "uint32_t __stdcall GetNamedSecurityInfoW(const char16_t *, int, uint32_t, void *, void *, void *, void *, _Out_ void **)",
    ),
  };
}
function windowsApi() {
  if (process.platform !== "win32") throw new Error("The Windows command sandbox needs Windows");
  api ??= loadApi();
  return api;
}

/** Lowers a running process's primary token to Low integrity; it can never be raised again. */
export function lowerProcessIntegrity(pid: number) {
  const native = windowsApi();
  const processHandle = native.openProcess(PROCESS_QUERY_INFORMATION, 0, pid);
  if (!processHandle) throw new Error("Could not restrict the local command process");
  const token: unknown[] = [null];
  const sid: unknown[] = [null];
  try {
    if (!native.openProcessToken(processHandle, TOKEN_ADJUST_DEFAULT | TOKEN_QUERY, token))
      throw new Error("Could not restrict the local command process");
    if (!native.stringToSid(LOW_INTEGRITY_SID, sid)) throw new Error("Could not restrict the local command process");
    const label = koffi.as({ Sid: sid[0], Attributes: SE_GROUP_INTEGRITY }, koffi.pointer(native.label));
    const size = koffi.sizeof(native.label) + native.sidLength(sid[0]);
    if (!native.setTokenInformation(token[0], TOKEN_INTEGRITY_LEVEL, label, size))
      throw new Error("Could not restrict the local command process");
  } finally {
    if (sid[0]) native.localFree(sid[0]);
    if (token[0]) native.closeHandle(token[0]);
    native.closeHandle(processHandle);
  }
}

function setLabel(folder: string, sddl: string) {
  const native = windowsApi();
  const descriptor: unknown[] = [null];
  if (!native.stringToDescriptor(sddl, SDDL_REVISION_1, descriptor, null))
    throw new Error("Could not prepare the sandbox folder label");
  try {
    const present = [0];
    const sacl: unknown[] = [null];
    const defaulted = [0];
    if (!native.descriptorSacl(descriptor[0], present, sacl, defaulted) || !present[0])
      throw new Error("Could not prepare the sandbox folder label");
    // Windows propagates the inheritable label to existing children of the folder.
    const status = native.setNamedSecurity(folder, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, null, null, null, sacl[0]);
    if (status !== 0) throw new Error(`Could not label the sandbox folder (${status})`);
  } finally {
    native.localFree(descriptor[0]);
  }
}

/** The folder's mandatory label in SDDL form, or "" when it has none. */
export function folderIntegrityLabel(folder: string) {
  const native = windowsApi();
  const descriptor: unknown[] = [null];
  const status = native.getNamedSecurity(folder, SE_FILE_OBJECT, LABEL_SECURITY_INFORMATION, null, null, null, null, descriptor);
  if (status !== 0) throw new Error(`Could not read the sandbox folder label (${status})`);
  try {
    const text: unknown[] = [null];
    if (!native.descriptorToString(descriptor[0], SDDL_REVISION_1, LABEL_SECURITY_INFORMATION, text, null))
      throw new Error("Could not read the sandbox folder label");
    try {
      return koffi.decode(text[0], "char16_t", -1) as string;
    } finally {
      native.localFree(text[0]);
    }
  } finally {
    native.localFree(descriptor[0]);
  }
}

export function hasLowIntegrityLabel(folder: string) {
  return /\(ML;[^;]*OICI[^;]*;NW;;;LW\)/i.test(folderIntegrityLabel(folder));
}

export function labelLowIntegrity(folder: string) {
  setLabel(folder, LOW_LABEL_SDDL);
}

export function clearLowIntegrityLabel(folder: string) {
  setLabel(folder, MEDIUM_LABEL_SDDL);
}

/**
 * Remembers which folders Desktop labeled, so turning the sandbox off restores exactly those
 * and never a folder the owner labeled themselves. One store per Desktop data root.
 */
export class LowIntegrityLabelStore {
  private labeled?: Set<string>;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly file: string,
    private readonly operations = {
      has: hasLowIntegrityLabel,
      label: labelLowIntegrity,
      clear: clearLowIntegrityLabel,
    },
  ) {}

  private async load() {
    if (this.labeled) return this.labeled;
    const raw = await readFile(this.file, "utf8").catch(() => "[]");
    let parsed: unknown = [];
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = [];
    }
    this.labeled = new Set(Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && path.win32.isAbsolute(item)) : []);
    return this.labeled;
  }

  private async save(labeled: Set<string>) {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify([...labeled]), { mode: 0o600 });
    await rename(temporary, this.file);
  }

  private serial<T>(work: () => Promise<T>) {
    const next = this.chain.catch(() => undefined).then(work);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Labels each folder once; a folder already labeled Low by someone else is left untracked. */
  ensure(folders: readonly string[]) {
    return this.serial(async () => {
      const labeled = await this.load();
      let changed = false;
      for (const folder of folders) {
        if (this.operations.has(folder)) continue;
        this.operations.label(folder);
        labeled.add(folder.toLowerCase());
        changed = true;
      }
      if (changed) await this.save(labeled);
    });
  }

  /** Restores every folder Desktop labeled; missing folders are forgotten. */
  restoreAll() {
    return this.serial(async () => {
      const labeled = await this.load();
      const failed = new Set<string>();
      for (const folder of labeled) {
        try {
          this.operations.clear(folder);
        } catch (error) {
          if (!isMissing(error)) failed.add(folder);
        }
      }
      this.labeled = failed;
      await this.save(failed);
      return { restored: labeled.size - failed.size, failed: failed.size };
    });
  }
}

function isMissing(error: unknown) {
  return error instanceof Error && /\((?:2|3)\)$/.test(error.message);
}
