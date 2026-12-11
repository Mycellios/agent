import { LoadingSkeleton } from "../../components/LoadingSkeleton";
import { StoreAppHeader } from "./StoreAppHeader";
import type { Bot, HostedWebCard, HostedWebDraft } from "@mycellios/contracts";
import { Button, Input, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@mycellios/ui-web";
import {
  ArrowUpRight,
  Code2,
  Copy,
  Eye,
  Globe2,
  Pin,
  Plus,
  MoreHorizontal,
  Waves,
} from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { matches } from "./catalog";
import { appPath } from "../../lib/app-path";
import { demoStudioEnabled } from "../../lib/hifa-store";
import {
  clearWebEditor,
  readWebEditor,
} from "../../lib/hosted-web-editor-state";
import { createSpaceRpc, selectedSpaceId } from "../../lib/rpc";
import "./hosted-webs.css";
import { StoreAppCard } from "./StoreAppCard";
import { HostedAppFrame } from "./HostedAppFrame";
import {
  DesktopHostedAppsError,
  HostedAppDesktopActions,
  HostedAppDesktopMenuItems,
  InstalledHostedApps,
  useDesktopHostedApps,
} from "./DesktopHostedApps";
import { FirstPartyApps, matchingFirstPartyApps } from "./FirstPartyApps";
import { WebEditor } from "./HostedWebEditor";
import {
  CAPABILITY_LABELS,
  encode,
  issue,
  publishedWebPath,
} from "./hosted-web-files";

type Filter = "discover" | "trending" | "pinned" | "mine";
const VideoEditor = lazy(() => import("./VideoEditor").then(module => ({default: module.VideoEditor})));
const MycelliosCreate = lazy(() => import("./MycelliosCreate").then(module => ({default: module.MycelliosCreate})));
const DemoStudio = lazy(() => import("./DemoStudio").then(module => ({default: module.DemoStudio})));
const Cadencia = lazy(() => import("../cadencia/Cadencia"));
const starter = `<!doctype html>\n<html lang="es">\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n<title>Mi web</title>\n<style>body{font:18px system-ui;background:#f7f5ef;color:#243e2c;max-width:760px;margin:80px auto;padding:24px}h1{font-size:48px;letter-spacing:-.03em}</style>\n<h1>Una idea con su propio espacio.</h1>\n<p>Edita esta web o sube los archivos que has creado con tu Mico.</p>\n</html>`;
export function HostedWebs({
  scope,
  spaceId,
  bots,
  onOpenStudio,
  activeBotId,
  onShowBot,
  onCreateBot,
}: {
  scope: string;
  spaceId?: string | null;
  bots: Bot[];
  activeBotId?: string;
  onOpenStudio?: () => void;
  onShowBot: (id: string) => void;
  onCreateBot: () => void;
}) {
  // Pin every async operation to the Space that mounted this workspace.
  const client = useMemo(
    () => createSpaceRpc(spaceId ?? selectedSpaceId()),
    [scope, spaceId],
  );
  const [filter, setFilter] = useState<Filter>("discover");
  // Desktop only: open or install published apps as their own windows on this computer.
  const desktopApps = useDesktopHostedApps(spaceId ?? selectedSpaceId());
  const [query, setQuery] = useState("");
  const [params, setParams] = useSearchParams();
  const cadenciaMatch =
    filter === "discover" &&
    matches(
      query,
      "Cadencia",
      "recortar silencios vocales alargadas voz audio vídeo",
    );
  const firstPartyMatch = filter === "discover" && matchingFirstPartyApps(query).length > 0;
  const openTool = (app?: string) => {
    const next = new URLSearchParams(params);
    if (app) next.set("app", app); else next.delete("app");
    setParams(next);
  };
  const openCadencia = () => {
    const next = new URLSearchParams(params);
    next.set("app", "cadencia");
    setParams(next);
  };
  const [rows, setRows] = useState<HostedWebCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<HostedWebDraft | null>(
    () => readWebEditor(scope)?.draft ?? null,
  );
  const [open, setOpen] = useState<HostedWebCard | null>(null);
  const [refresh, setRefresh] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const timer = setTimeout(
      () => {
        void client.webs
          .list({ filter, query })
          .then((result) => {
            if (active) setRows(result);
          })
          .catch((error) => {
            if (active) setError(issue(error));
          })
          .finally(() => {
            if (active) setLoading(false);
          });
      },
      query ? 180 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, filter, query, refresh]);
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (error) {
      if (alive.current) setError(issue(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  const edit = (id: string) =>
    act(async () => {
      const next = await client.webs.draft({ id });
      if (alive.current) {
        setOpen(null);
        setDraft(next);
      }
    });
  const create = () => {
    const id = crypto.randomUUID();
    setError("");
    setOpen(null);
    setDraft({
      id,
      version: 0,
      slug: `web-${id.slice(0, 8)}`,
      title: "Mi web",
      summary: "",
      bundle: { files: [{ path: "index.html", base64: encode(starter) }] },
      published: false,
    });
  };
  const antseed = () =>
    act(async () => {
      const next = await client.webs.antseed({ id: crypto.randomUUID() });
      if (alive.current) {
        setDraft(next);
        setRefresh((value) => value + 1);
      }
    });
  const clone = (id: string) =>
    act(async () => {
      const next = await client.webs.clone({ id, newId: crypto.randomUUID() });
      if (alive.current) {
        setOpen(null);
        setDraft(next);
        setRefresh((value) => value + 1);
      }
    });
  if (params.get("app") === "video-edit") return <Suspense fallback={<LoadingSkeleton label="Abriendo editor…" layout="detail" className="mx-auto w-full max-w-3xl p-6" />}><VideoEditor onBack={() => openTool()} /></Suspense>;
  if (["create", "ai-studio"].includes(params.get("app") ?? "")) return <Suspense fallback={<LoadingSkeleton label="Abriendo creación…" layout="detail" className="mx-auto w-full max-w-3xl p-6" />}><MycelliosCreate onBack={() => openTool()} /></Suspense>;
  if (params.get("app") === "demo-studio" && demoStudioEnabled()) return <Suspense fallback={<LoadingSkeleton label="Demo Studio" layout="detail" className="mx-auto w-full max-w-3xl p-6" />}><DemoStudio onBack={() => openTool()} /></Suspense>;
  if (params.get("app") === "cadencia")
    return (
      <Suspense
        fallback={
          <LoadingSkeleton label="Abriendo Cadencia…" layout="detail" className="mx-auto w-full max-w-3xl p-6" />
        }
      >
        <Cadencia
          scope={scope}
          onBack={() => {
            const next = new URLSearchParams(params);
            next.delete("app");
            setParams(next);
          }}
        />
      </Suspense>
    );
  if (draft)
    return (
      <WebEditor
        scope={scope}
        key={draft.id}
        initial={draft}
        bots={bots}
        onShowBot={onShowBot}
        onCreateBot={onCreateBot}
        spaceId={spaceId ?? selectedSpaceId()}
        client={client}
        onBack={() => {
          clearWebEditor(scope);
          setDraft(null);
          setRefresh((value) => value + 1);
        }}
        onPublished={() => setRefresh((value) => value + 1)}
      />
    );
  return (
    <section className="hw-directory" aria-labelledby="webs-title">
      {open ? (
        <>
          <StoreAppHeader title={open.title} onBack={() => {
            setOpen(null);
            setRefresh((value) => value + 1);
          }}>
            <div className="hw-actions">
              {(open.owned || open.visibility === "public" || open.role === undefined) && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void clone(open.id)}
                >
                  <Copy /> Clonar
                </Button>
              )}
              {(open.owned || open.role === "edit") && (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void edit(open.id)}
                >
                  <Code2 /> Editar
                </Button>
              )}
              {/* Only a public app has an address that opens outside the Store. */}
              {(open.visibility === "public" || open.role === undefined) && (
                <Button
                  variant="secondary"
                  render={
                    <a
                      href={publishedWebPath(open.slug)}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  }
                >
                  <ArrowUpRight /> Abrir web
                </Button>
              )}
              <HostedAppDesktopActions desktop={desktopApps} site={open} spaceId={spaceId ?? selectedSpaceId()} />
            </div>
          </StoreAppHeader>
          <DesktopHostedAppsError desktop={desktopApps} />
          {error && (
            <p className="hw-error" role="alert">
              {error}
            </p>
          )}
          <HostedAppFrame key={open.id} site={open} client={client.webs} />
          {open.capabilities?.length ? (
            <p className="hw-source">
              Permisos de esta app:{" "}
              {open.capabilities.map((name) => CAPABILITY_LABELS[name]).join(" · ")}
            </p>
          ) : null}
          {open.title === "Antseed Radar" && (
            <p className="hw-source">
              Datos públicos de Antseed.{" "}
              <a
                href="https://antseed.com/docs/api/routing/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Ver la fuente y sus límites <ArrowUpRight size={12} />
              </a>
            </p>
          )}
        </>
      ) : (
        <>
          <header className="rk-market-heading hw-heading">
            <div>
              <h1 id="webs-title">Hifa Store</h1>
            </div>
            <div className="hw-actions"><Button onClick={create}>
              <Plus /> Crear app
            </Button></div>
          </header>
          <div className="hw-toolbar">
            <nav aria-label="Explorar apps">
              {(
                [
                  ["discover", "Explorar"],
                  ["trending", "Tendencias"],
                  ["pinned", "Fijadas"],
                  ["mine", "Mis apps"],
                ] as const
              ).map(([id, label]) => (
                <Button
                  key={id}
                  variant="ghost"
                  aria-pressed={filter === id}
                  onClick={() => setFilter(id)}
                >
                  {label}
                </Button>
              ))}
            </nav>
            <Input
              type="search"
              aria-label="Buscar apps"
              placeholder="Buscar apps…"
              value={query}
              maxLength={100}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <DesktopHostedAppsError desktop={desktopApps} />
          {filter === "discover" && !query && <InstalledHostedApps desktop={desktopApps} />}
          {error && (
            <div className="hw-error" role="alert">
              {error}{" "}
              <Button
                variant="secondary"
                onClick={() => setRefresh((value) => value + 1)}
              >
                Reintentar
              </Button>
            </div>
          )}
          {(
              <>
                {filter === "trending" && (
                  <p className="hw-caption">
                    Ordenadas por visitas distintas en los últimos 7 días.
                  </p>
                )}
                {(!error && rows.length) ||
                cadenciaMatch ||
                firstPartyMatch ? (
                  <div className="hw-grid">
                    {cadenciaMatch && (
                      <StoreAppCard title="Cadencia"
                        description="Recorta silencios y revisa vocales alargadas. Escucha el antes y después."
                        icon={<Waves size={18} />} metadata={<><Globe2 size={13} aria-hidden="true" /> Navegador</>}
                        onOpen={openCadencia} openLabel="Abrir Cadencia"
                        cover={<img src={appPath("/mycellios/cadencia-cover-v1.png")}
                          alt="Ondas de voz de terciopelo y tijeras de edición" width={1536} height={1024} />} />
                    )}
                    {filter === "discover" && <FirstPartyApps query={query} bots={bots} scope={scope}
                      activeBotId={activeBotId} onOpenEdit={() => openTool("video-edit")} onOpenStudio={onOpenStudio} onOpenCreate={() => openTool("ai-studio")} onOpenDemo={() => openTool("demo-studio")} />}

                    {!error && rows.map((row) => (
                      <StoreAppCard key={row.id} title={row.title}
                        description={row.summary || "Una web creada en Mycellios."}
                        icon={<Globe2 size={18} />}
                        metadata={<><Eye size={13} aria-hidden="true" /> {row.views} visitas · {row.published ? `v${row.revision}` : "Borrador privado"}</>}
                        onOpen={() => row.published ? setOpen(row) : void edit(row.id)}
                        openLabel={`${row.published ? "Abrir" : "Editar"} ${row.title}`}
                        titleActions={<DropdownMenu>
                          <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Opciones de ${row.title}`} />}>
                            <MoreHorizontal size={16} aria-hidden="true" />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem disabled={busy} onClick={() => void act(async () => {
                              await client.webs.pin({ id: row.id, pinned: !row.pinned });
                              if (alive.current) setRefresh(value => value + 1);
                            })}><Pin size={15} /> {row.pinned ? "Desfijar" : "Fijar"}</DropdownMenuItem>
                            {row.published && (row.owned || row.visibility === "public" || row.role === undefined) && <DropdownMenuItem disabled={busy} onClick={() => void clone(row.id)}><Copy size={15} /> Clonar</DropdownMenuItem>}
                            {(row.owned || row.role === "edit") && <DropdownMenuItem disabled={busy} onClick={() => void edit(row.id)}><Code2 size={15} /> Editar</DropdownMenuItem>}
                            <HostedAppDesktopMenuItems desktop={desktopApps} site={row} spaceId={spaceId ?? selectedSpaceId()} />
                          </DropdownMenuContent>
                        </DropdownMenu>}
                        cover={row.coverPath&&row.coverRevisionId?<img className="mycellios-app-cover-image" src={`${publishedWebPath(row.slug)}_versions/${encodeURIComponent(row.coverRevisionId)}/${row.coverPath}`} alt={`Carátula de ${row.title}`} />:<div className={`hw-cover ${row.title === "Antseed Radar" ? "hw-antseed" : ""}`} aria-hidden="true">
                          {row.title === "Antseed Radar" ? <>
                            <span className="hw-radar-mark"><span /><span /><span /><span /><span /><span /></span>
                            <span>Antseed<br /><b>Radar</b></span>
                          </> : <><Globe2 size={38} strokeWidth={1.2} /><span>{row.title}</span></>}
                        </div>}
                      />
                    ))}
                  </div>
                ) : !loading ? (
                  <div className="hw-empty">
                    <Globe2 size={36} strokeWidth={1.2} />
                    <h2>
                      {query
                        ? "No encontramos esa app"
                        : filter === "pinned"
                          ? "Tus apps favoritas, a mano"
                          : filter === "mine"
                            ? "Dale una dirección a tu próxima idea"
                            : "La primera app puede ser la tuya"}
                    </h2>
                    <p>
                      {filter === "pinned"
                        ? "Fija una app del directorio para encontrarla aquí."
                        : "Sube HTML, CSS, JavaScript e imágenes. Mycellios pone el espacio y la dirección."}
                    </p>
                    {!query && filter !== "pinned" && (
                      <div className="hw-actions">
                        <Button onClick={create}>Crear app</Button>
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() => void antseed()}
                        >
                          Empezar con Antseed Radar
                        </Button>
                      </div>
                    )}
                  </div>
                ) : null}
                {loading && rows.length === 0 ? (
                  <LoadingSkeleton label="Cargando apps…" layout="cards" className="mt-4" />
                ) : null}
              </>
          )}
        </>
      )}
    </section>
  );
}
