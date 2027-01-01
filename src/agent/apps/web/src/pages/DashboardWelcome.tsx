import { useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import {
  FileText,
  LayoutDashboard,
  ListChecks,
  MessageCircle,
  Pause,
  Play,
  Plus,
  Target,
} from "lucide-react";
import { type CSSProperties, type Ref, useState } from "react";
import { EmptyField } from "./DashboardMotion";
import type { SporeForm } from "./DashboardSpores";

/** The empty dashboard. Each suggestion regroups the spores into what it would track. */
export function DashboardWelcome({
  hasMico,
  hasReports,
  launch,
  onAsk,
  onCreate,
}: {
  hasMico: boolean;
  hasReports: boolean;
  launch: Ref<HTMLButtonElement>;
  onAsk: (source: HTMLElement, topic?: string) => void;
  onCreate: (source: HTMLElement) => void;
}) {
  const { t } = useLingui();
  const [shown, setShown] = useState<SporeForm>(0);
  const [preview, setPreview] = useState<SporeForm | null>(null);
  // The scene stays on the chosen topic while the person writes about it.
  const [chosen, setChosen] = useState<SporeForm | null>(null);
  const [paused, setPaused] = useState(false);
  const form = preview ?? chosen;
  const suggestions = [
    { topic: t`Messages with my Mico`, icon: MessageCircle, form: 1 },
    { topic: t`Open tasks`, icon: ListChecks, form: 2 },
    { topic: t`My goals this month`, icon: Target, form: 3 },
    { topic: t`A weekly report`, icon: FileText, form: 4 },
  ] as const;
  function show(next: SporeForm) {
    setPreview(next);
    setShown(next);
  }
  const leave = () => setPreview(null);
  return (
    <div className="panel-empty">
      <EmptyField form={form} paused={paused} onForm={setShown} />
      <div className="panel-empty-copy">
        <h2 className="font-semibold">
          {t`What would you like to track?`.split(" ").map((word, i) => (
            <span key={i} style={{ "--word": i } as CSSProperties}>
              {i > 0 && " "}
              <span>{word}</span>
            </span>
          ))}
        </h2>
        <p>{t`Ask your Mico for a chart, a number, a note or a report.`}</p>
        {!hasReports && (
          <div className="panel-empty-actions">
            {hasMico && (
              <Button size="lg" onClick={(event) => onCreate(event.currentTarget)}>
                <LayoutDashboard />
                {t`Create full dashboard`}
              </Button>
            )}
            <Button
              ref={launch}
              size="lg"
              variant={hasMico ? "ghost" : "default"}
              onClick={(event) => onAsk(event.currentTarget)}
            >
              {hasMico ? <MessageCircle /> : <Plus />}
              {hasMico ? t`Ask Mico` : t`Create a Mico`}
            </Button>
          </div>
        )}
      </div>
      <div className="panel-empty-art">
        <Button
          variant="ghost"
          size="icon"
          className="panel-empty-pause"
          aria-label={paused ? t`Resume animation` : t`Pause animation`}
          title={paused ? t`Resume animation` : t`Pause animation`}
          onClick={() => setPaused(!paused)}
        >
          {paused ? <Play /> : <Pause />}
        </Button>
      </div>
      {hasMico && (
        <div className="panel-suggestions">
          {suggestions.map(({ topic, icon: Icon, form: own }) => (
            <Button
              key={own}
              variant="ghost"
              data-lit={(form ?? shown) === own}
              onPointerEnter={() => show(own)}
              onPointerCancel={leave}
              onFocus={() => show(own)}
              onBlur={leave}
              onPointerLeave={(event) => {
                if (!event.currentTarget.matches(":focus-visible")) leave();
              }}
              onClick={(event) => {
                setChosen(own);
                onAsk(event.currentTarget, topic);
              }}
            >
              <Icon aria-hidden="true" />
              <span>{topic}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
