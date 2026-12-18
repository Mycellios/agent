import { useLingui } from "@lingui/react/macro";
import { QWEN_VOICES, type QwenVoice } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { Check, Play, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { appPath } from "../../lib/app-path";
import "./qwen-voice-picker.css";

const waves = {
  default: [4, 7, 12, 9, 18, 26, 17, 12, 20, 11, 6, 8, 13, 19, 11, 6, 4],
  brisa: [5, 11, 19, 14, 8, 6, 11, 17, 26, 20, 13, 7, 9, 16, 12, 8, 4],
  albor: [4, 6, 15, 22, 13, 19, 11, 6, 8, 14, 23, 26, 17, 10, 13, 7, 4],
};

export function QwenVoicePicker({ omni, value, onChange, onPlaying }: {
  omni?: boolean;
  value: QwenVoice;
  onChange: (voice: QwenVoice) => void;
  onPlaying: (active: boolean) => void;
}) {
  const { t } = useLingui();
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<QwenVoice>();
  const [failed, setFailed] = useState(false);
  useEffect(() => () => {
    const current = audio.current;
    audio.current = null;
    current?.pause();
    onPlaying(false);
  }, [onPlaying]);

  const voices = omni ? { default: "Tina", brisa: "Katerina", albor: "Ryan" } : undefined;
  function listen(id: QwenVoice) {
    const previous = audio.current;
    audio.current = null;
    previous?.pause();
    setFailed(false);
    if (playing === id) {
      setPlaying(undefined);
      onPlaying(false);
      return;
    }
    const sample = new Audio(appPath(`/audio/qwen/${voices?.[id] ?? id}.mp3`));
    audio.current = sample;
    setPlaying(id);
    onPlaying(true);
    function finish(error: boolean) {
      if (audio.current !== sample) return;
      audio.current = null;
      setPlaying(undefined);
      onPlaying(false);
      setFailed(error);
    }
    sample.onended = () => finish(false);
    sample.onpause = () => finish(false);
    sample.onerror = () => finish(true);
    void sample.play().catch(() => finish(true));
  }

  return <fieldset className="min-w-0 p-3">
    <legend className="sr-only">{t`Voice`}</legend>
    <div className="grid grid-cols-3 gap-2">
      {QWEN_VOICES.map(id => {
        const selected = value === id;
        const active = playing === id;
        const name = voices ? voices[id] : id === "default" ? "Anqian" : id === "brisa" ? "Brisa" : "Albor";
        return <div key={id} className="qwen-voice" data-voice={id} data-selected={selected} data-playing={active}>
          <Button type="button" variant="ghost" className="qwen-choice" aria-pressed={selected}
            onClick={() => onChange(id)}>
            {selected && <Check className="absolute right-1.5 top-1.5 size-3.5" aria-hidden />}
            <span className="qwen-wave" aria-hidden>{waves[id].map((height, i) =>
              <span key={i} style={{ height, animationDelay: `${-i * 93}ms` }} />)}</span>
            <span className="max-w-full truncate">{name}</span>
          </Button>
          <Button type="button" variant="ghost" className="qwen-sample"
            aria-label={`${active ? t`Stop` : t`Listen`} · ${name}`} onClick={() => listen(id)}>
            {active ? <Square fill="currentColor" aria-hidden /> : <Play fill="currentColor" aria-hidden />}
          </Button>
        </div>;
      })}
    </div>
    {failed && <p role="alert" className="mt-2 text-sm text-destructive">{t`Could not play the sound. Check your audio output.`}</p>}
  </fieldset>;
}
