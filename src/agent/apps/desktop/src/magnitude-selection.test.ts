import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MAGNITUDE_AUTO_MODEL_ID, isDeviceModelId, type LocalModelInfo, type LocalModelsStatus } from "@mycellios/contracts";
import { expect, it, vi } from "vitest";

import { estimatedSpeed, hardwareProfile, LocalModels, localModelSpec, modelFit, parseDevices } from "./local-models.js";
import { localDiskBytes, selectMagnitude } from "./magnitude-selection.js";

const GiB = 1024 ** 3;
const small = "magnitude-lfm2.5-350m";
const large = "magnitude-lfm2.5-1.2b-instruct";
const resources = { availableRam: 12 * GiB, availableDisk: 8 * GiB };
const cpu = hardwareProfile([], 16 * GiB);
const shared = hardwareProfile(parseDevices("Vulkan0: AMD Radeon(TM) 890M Graphics (16444 MiB, 15622 MiB free)"), 16 * GiB);
const discrete = (free: number) => hardwareProfile(parseDevices(`CUDA0: NVIDIA RTX (12288 MiB, ${free} MiB free)`), 16 * GiB);
function catalog(hardware = cpu, measurements: Record<string, number> = {}): LocalModelsStatus {
  const models = [small, large, "qwen3.5-2b"].map((id): LocalModelInfo => {
    const model = localModelSpec(id);
    const generation = measurements[id];
    const speed = generation !== undefined ? { prefill: 240, generation, measured: true } : estimatedSpeed(model, hardware);
    return { ...model, engine: model.engine === "magnitude" ? "magnitude" : undefined, installed: speed.measured,
      fit: modelFit(model, hardware, speed), speed };
  });
  return { supported: true, inspected: true, hardware, models };
}

it("offers a concrete download for CPU, unified or discrete graphics and respects current memory pressure", () => {
  expect(selectMagnitude(catalog(cpu), resources)?.modelId).toBe(small);
  expect(selectMagnitude(catalog(shared), resources)?.modelId).toBe(large);
  expect(selectMagnitude(catalog(discrete(10000)), resources)?.modelId).toBe(large);
  expect(selectMagnitude(catalog(discrete(2048)), resources)?.modelId).toBe(small);
  expect(selectMagnitude(catalog(discrete(512)), resources)).toBeNull();
  expect(selectMagnitude(catalog(shared), { ...resources, availableRam: 2 * GiB })?.modelId).toBe(small);
  expect(selectMagnitude(catalog(shared), { ...resources, availableRam: GiB })).toBeNull();
  expect(selectMagnitude(catalog(hardwareProfile([], 2 * GiB)), resources)).toBeNull();
});

it("accounts for engine extraction separately from network size and does not promise a download on unknown storage", () => {
  const engine = { bytes: 200_000_000, executable: { bytes: 385_129_112 } };
  const status = catalog(shared);
  const limited = { availableRam: 8 * GiB, availableDisk: 2 * GiB };
  expect(selectMagnitude(status, limited)).toEqual({ modelId: large, downloadBytes: localModelSpec(large).bytes });
  expect(selectMagnitude(status, { ...limited, engine })).toEqual({ modelId: small, downloadBytes: localModelSpec(small).bytes + engine.bytes });
  expect(selectMagnitude(status, { ...limited, engine, availableDisk: GiB })).toBeNull();
  expect(selectMagnitude(status, { availableRam: limited.availableRam })).toBeNull();
});

it("prioritizes usable installations over estimates and prefers the larger model only if fast enough", () => {
  const local = catalog(shared, { [small]: 18 });
  expect(selectMagnitude(local, { availableRam: resources.availableRam })).toEqual({ modelId: small, downloadBytes: 0 });
  expect(selectMagnitude(local, resources)?.modelId).toBe(small);
  expect(selectMagnitude(catalog(cpu, { [small]: 70, [large]: 22 }), resources)?.modelId).toBe(large);
  expect(selectMagnitude(catalog(cpu, { [small]: 70, [large]: 18 }), resources)?.modelId).toBe(small);
  expect(selectMagnitude(catalog(cpu, { [small]: 16, [large]: 11 }), resources)?.modelId).toBe(small);
  expect(selectMagnitude(catalog(cpu, { [small]: 5, [large]: 8, "qwen3.5-2b": 90 }), resources)).toBeNull();
});

it("keeps the resident choice usable under pressure, then reevaluates after unload", () => {
  const status = catalog(shared, { [small]: 52, [large]: 31 });
  const pressure = { availableRam: 2 * GiB, availableDisk: 0 };
  expect(selectMagnitude({ ...status, loaded: large }, pressure)?.modelId).toBe(large);
  expect(selectMagnitude(status, pressure)?.modelId).toBe(small);
  expect(selectMagnitude(status, resources)?.modelId).toBe(large);
});

it("resolves only an installed Magnitude model at use time, never a sibling engine or an unconfirmed download", async () => {
  const dir = await mkdtemp(join(tmpdir(), "auto-devices-"));
  const fetcher = vi.fn<typeof fetch>();
  const models = new LocalModels(dir, fetcher);
  try {
    expect(isDeviceModelId(MAGNITUDE_AUTO_MODEL_ID)).toBe(true);
    expect(() => localModelSpec(MAGNITUDE_AUTO_MODEL_ID)).toThrow("Unknown local model");
    expect(await localDiskBytes(join(dir, "missing", "models"))).toBeGreaterThan(0);
    await expect(models.warm(MAGNITUDE_AUTO_MODEL_ID)).rejects.toThrow("No installed Magnitude");
    const snapshot = catalog(cpu, { [small]: 60, [large]: 30 });
    snapshot.magnitudeAuto = selectMagnitude(snapshot, resources);
    const status = vi.spyOn(models, "status").mockResolvedValue(snapshot);
    const resolvedModel = (modelId: string) => ({ modelId, process: { exitCode: null } });
    Object.assign(models, { loaded: resolvedModel(large) });
    expect((await models.endpoint(MAGNITUDE_AUTO_MODEL_ID)).modelId).toBe(large);
    snapshot.magnitudeAuto = { modelId: small, downloadBytes: 0 };
    expect((await models.endpoint(large)).modelId).toBe(large);
    Object.assign(models, { loaded: resolvedModel(small) });
    expect((await models.endpoint(MAGNITUDE_AUTO_MODEL_ID)).modelId).toBe(small);
    snapshot.magnitudeAuto = { modelId: "qwen3.5-2b", downloadBytes: 0 };
    await expect(models.endpoint(MAGNITUDE_AUTO_MODEL_ID)).rejects.toThrow("No installed Magnitude");
    expect(status).toHaveBeenCalledTimes(3);
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    Object.assign(models, { loaded: undefined });
    await models.shutdown();
    await rm(dir, { recursive: true, force: true });
  }
});
