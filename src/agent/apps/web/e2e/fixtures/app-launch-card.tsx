import { I18nProvider } from "@lingui/react";
import type { AppLaunch, AppLaunchAsk, AppManifest } from "@mycellios/contracts";
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppLaunchCard, type LaunchOutcome, type LaunchQuote } from "../../src/components/AppLaunchCard";
import type { LaunchValues } from "../../src/components/app-launch-card-model";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { AskCard } from "../../src/components/AskCard";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import "../../src/styles.css";

// Synthetic fixture: flat placeholder thumbnails and a pretend price; no app, model or Credits are touched.
const params = new URLSearchParams(location.search);
const lang = params.get("lang") === "en" ? "en" : "es";
const state = params.get("state") ?? "default";

const swatch = (body: string, bg: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160"><rect width="240" height="160" fill="${bg}"/>${body}</svg>`)}`;
const thumbnails: Record<string, string> = {
  "t-2d": swatch('<circle cx="120" cy="80" r="38" fill="#e07a5f"/><rect x="40" y="118" width="160" height="14" fill="#3d405b"/>', "#f2e9dc"),
  "t-3d": swatch('<polygon points="120,32 176,64 176,112 120,144 64,112 64,64" fill="#6d83a8"/><polygon points="120,32 176,64 120,96 64,64" fill="#9db4d6"/><polygon points="120,96 176,64 176,112 120,144" fill="#44587a"/>', "#e4e8ee"),
  "t-cartoon": swatch('<circle cx="120" cy="84" r="46" fill="#f4c542"/><circle cx="104" cy="74" r="7" fill="#222"/><circle cx="136" cy="74" r="7" fill="#222"/><rect x="100" y="100" width="40" height="8" fill="#222"/>', "#cfe8d5"),
  "t-noir": swatch('<rect x="150" y="30" width="46" height="46" fill="#d9d2bd"/><rect x="40" y="96" width="160" height="40" fill="#050608"/>', "#12151b"),
};
const inputs: AppManifest["inputs"] = [
  { id: "topic", label: "¿De qué trata el vídeo?", required: true, type: "text", maxLength: 1000 },
  { id: "style", label: "Estilo", required: true, type: "choice", options: ["2D", "3D", "Cartoon", "Noir"] },
  { id: "seconds", label: "Duración", required: true, type: "number", min: 10, max: 60 },
  { id: "format", label: "Formato", required: true, type: "choice", options: ["Vertical", "Cuadrado", "Horizontal"] },
  { id: "voice", label: "Voz", required: true, type: "choice", options: ["Voz del sistema", "Voz de la red", "ElevenLabs"] },
  { id: "music", label: "Música de fondo", required: false, type: "boolean" },
];
const launch: AppLaunch = {
  version: "1", summary: "Crea un vídeo corto animado con el estilo que elijas.", primary: "topic",
  sections: [
    { id: "look", label: "Estilo", collapsed: false, fields: ["style"] },
    { id: "more", label: "Más ajustes", collapsed: params.get("open") !== "1", fields: ["seconds", "format", "voice", "music"] },
  ],
  presentation: {
    style: {
      auto: true, default: { auto: true },
      options: {
        "2D": { description: "Dibujo plano", thumbnail: "t-2d" }, "3D": { description: "Volumen y luz", thumbnail: "t-3d" },
        Cartoon: { description: "Divertido", thumbnail: "t-cartoon" }, Noir: { description: "Oscuro y tenso", thumbnail: "t-noir" },
      },
    },
    seconds: { default: 30, unit: "s", step: 5 },
    format: { default: "Vertical" },
    voice: { default: "Voz del sistema" },
    music: { default: true },
  },
  quote: { step: "render", inputs: ["style", "seconds", "format", "voice"] },
  submit: { label: "Crear vídeo", step: "script" },
  locales: {
    en: {
      summary: "Make a short animated video in the style you pick.", submit: "Create video",
      sections: { look: "Style", more: "More settings" },
      inputs: { topic: "What is the video about?", style: "Style", seconds: "Length", format: "Format", voice: "Voice", music: "Background music" },
      options: { format: { Vertical: "Vertical", Cuadrado: "Square", Horizontal: "Horizontal" }, voice: { "Voz del sistema": "System voice", "Voz de la red": "Network voice" } },
      descriptions: { style: { "2D": "Flat drawing", "3D": "Depth and light", Cartoon: "Playful", Noir: "Dark and tense" } },
    },
  },
};

// The verifier supplies the actual resolved offer. The only stub is the answer transport.
declare global {
  interface Window {
    __launchOffer?: AppLaunchAsk;
    __answers?: string[];
  }
}

function Studio({ offer }: { offer: AppLaunchAsk }) {
  const answers = useRef<string[]>([]);
  return (
    <main className="mx-auto max-w-3xl p-4" style={params.has("narrow") ? { maxWidth: 360 } : undefined}>
      <AskCard
        block={{ kind: "ask", status: "pending", text: offer.launch.summary, appLaunch: offer }}
        canAnswer
        canDismiss={false}
        isRunUser={state !== "other-user"}
        onAnswer={async (text) => {
          answers.current.push(text);
          window.__answers = answers.current;
          if (state === "retry" && answers.current.length === 1) throw new Error("Try again");
        }}
        onDismiss={async () => { throw new Error("Unexpected dismissal"); }}
      />
    </main>
  );
}

function Fixture() {
  const [quote, setQuote] = useState<LaunchQuote>(state === "unavailable" ? { state: "unavailable" } : { state: "checking" });
  const [outcome, setOutcome] = useState<LaunchOutcome | undefined>(
    state === "outcome" ? { kind: "launched", maximumMicrounits: 156_000 } : undefined,
  );
  const timer = useRef<number>(0);
  const onQuoteRequest = (values: LaunchValues) => {
    if (state === "unavailable") return;
    setQuote({ state: "checking" });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const seconds = typeof values.seconds === "number" ? values.seconds : 30;
      setQuote({ state: "ready", maximumMicrounits: Math.round(seconds * 5_200) });
    }, 250);
  };
  return (
    <main className="p-5">
      <AppLaunchCard
        appName={lang === "en" ? "Video studio" : "Estudio de vídeo"}
        launch={launch}
        inputs={inputs}
        thumbnails={thumbnails}
        suggestions={state === "empty" ? undefined : { topic: "El caso del faro que se apagó una noche de tormenta" }}
        quote={quote}
        availableMicrounits={state === "short" ? 40_000 : 4_800_000}
        canLaunch={state !== "other-user"}
        outcome={outcome}
        demo={params.get("demo") === "1"}
        onQuoteRequest={onQuoteRequest}
        onLaunch={async (_values, maximum) => {
          (window as unknown as { __launched?: unknown }).__launched = { values: _values, maximum };
          setOutcome({ kind: "launched", maximumMicrounits: maximum });
        }}
        onDismiss={async () => setOutcome({ kind: "dismissed" })}
      />
    </main>
  );
}

applyResolvedAppearance(params.has("dark") ? "dark" : "light");
void bootstrapI18n(lang).then(() => createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}>
    {window.__launchOffer ? <Studio offer={window.__launchOffer} /> : <Fixture />}
  </I18nProvider>,
));
