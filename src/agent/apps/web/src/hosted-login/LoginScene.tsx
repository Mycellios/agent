import { useState } from "react";
import mushroom from "./mico-mushroom.png";
import node from "./mico-node.png";
import sprout from "./mico-sprout.png";

// Each local crop is paired with the face anchor and eye scale for that exact
// square in compact-mico-avatar.ts. Keep the hosted bundle independent of the
// Agent runtime and its full-size atlases. Coordinates use its 64-unit viewBox.
// Each contact ellipse [cx, cy, rx, ry] follows the base of its own silhouette.
const micos = [
  { name: "mushroom", face: [32.3333, 42.8333], scale: 0.92, contact: [32.3, 56, 13, 2.6], body: mushroom },
  { name: "sprout", face: [30.7, 42.5], scale: 1, contact: [26.5, 56.4, 17, 2.8], body: sprout },
  { name: "node", face: [37.4333, 40.4333], scale: 1, contact: [38, 53.8, 19, 2.8], body: node },
] as const;

// Only the options screen moves; login.css holds the Micos still on every other step.
export function LoginScene({ es }: { es: boolean }) {
  const [paused, setPaused] = useState(false);
  const label = paused
    ? es ? "Reanudar animación" : "Resume animation"
    : es ? "Pausar animación" : "Pause animation";
  return (
    <div className="login-scene" data-paused={paused || undefined}>
      <div className="login-scene-stage" aria-hidden="true">
        {micos.map(({ name, face, scale, contact, body }) => {
          return (
            <svg key={name} className={`login-mico login-mico-${name}`} viewBox="0 0 64 64" focusable="false">
              <ellipse className="login-mico-contact" cx={contact[0]} cy={contact[1]} rx={contact[2]} ry={contact[3]} />
              {/* Leans from the point where it touches the ground, so the base never slides. */}
              <g className="login-mico-body" style={{ transformOrigin: `${contact[0]}px ${contact[1]}px` }}>
                <image href={body} width="64" height="64" />
                <g className="login-mico-gaze" fill="#F4F0E4">
                  {[-1, 1].map(side => (
                    <rect key={side} className="login-mico-eye"
                      x={face[0] + (side * 4 - 1.6) * scale}
                      y={face[1] - 3.6 * scale}
                      width={3.2 * scale}
                      height={7.2 * scale}
                      rx={1.6 * scale}
                    />
                  ))}
                </g>
              </g>
            </svg>
          );
        })}
      </div>
      <button type="button" className="login-motion" aria-label={label} title={label}
        onClick={() => setPaused(value => !value)}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d={paused ? "M8 5l11 7-11 7z" : "M9 5v14M15 5v14"} />
        </svg>
      </button>
    </div>
  );
}
