import type { SVGProps } from "react";

/**
 * Mycellios' own navigation icons: a rounded outline with one soft duotone fill, drawn on a
 * 24px grid so they match each other instead of a generic icon set.
 */
export type RailIconProps = Omit<SVGProps<SVGSVGElement>, "ref"> & { size?: number; strokeWidth?: number };
export type RailIcon = (props: RailIconProps) => React.JSX.Element;

const DUO = 0.2;

function Icon({ size = 20, strokeWidth = 1.6, children, ...props }: RailIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      {children}
    </svg>
  );
}

/** Micos: the mushroom mascot. */
export const MicoIcon: RailIcon = (props) => (
  <Icon {...props}>
    <path d="M3.5 12.5C3.5 7.8 7.3 4 12 4s8.5 3.8 8.5 8.5z" fill="currentColor" fillOpacity={DUO} />
    <path d="M9 12.5v4.5a3 3 0 0 0 6 0v-4.5" />
    <circle cx="9" cy="8.5" r="1" fill="currentColor" stroke="none" />
    <circle cx="14.75" cy="8" r="0.75" fill="currentColor" stroke="none" />
  </Icon>
);

export const RoutinesIcon: RailIcon = (props) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="3" fill="currentColor" fillOpacity={DUO} stroke="none" />
    <path d="M19.5 12a7.5 7.5 0 0 1-13.4 4.6" />
    <path d="M4.5 12a7.5 7.5 0 0 1 13.4-4.6" />
    <path d="M18.4 3.6v3.9h-3.9" />
    <path d="M5.6 20.4v-3.9h3.9" />
  </Icon>
);

export const WorkflowsIcon: RailIcon = (props) => (
  <Icon {...props}>
    <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="2" fill="currentColor" fillOpacity={DUO} />
    <rect x="14" y="14" width="6.5" height="6.5" rx="2" />
    <circle cx="17.25" cy="6.75" r="2.5" />
    <path d="M10 6.75h4.75" />
    <path d="M6.75 10v4.25a3 3 0 0 0 3 3H14" />
  </Icon>
);

export const TasksIcon: RailIcon = (props) => (
  <Icon {...props}>
    <rect x="4" y="3.5" width="16" height="17" rx="4" fill="currentColor" fillOpacity={DUO} />
    <path d="m8.25 9.5 1.75 1.75 3.5-3.5" />
    <path d="M8.5 15.5h7" />
  </Icon>
);

export const ScheduleIcon: RailIcon = (props) => (
  <Icon {...props}>
    <path d="M3.5 9V8.5A3.5 3.5 0 0 1 7 5h10a3.5 3.5 0 0 1 3.5 3.5V10h-17z" fill="currentColor" fillOpacity={DUO} stroke="none" />
    <rect x="3.5" y="5" width="17" height="15.5" rx="3.5" />
    <path d="M8 3v4M16 3v4M3.5 10h17" />
    <circle cx="12" cy="15.25" r="1.6" fill="currentColor" stroke="none" />
  </Icon>
);

export const UsageIcon: RailIcon = (props) => (
  <Icon {...props}>
    <rect x="4" y="13" width="4" height="7" rx="1.5" />
    <rect x="10" y="9" width="4" height="11" rx="1.5" fill="currentColor" fillOpacity={DUO} />
    <rect x="16" y="4" width="4" height="16" rx="1.5" />
  </Icon>
);

export const ActivityIcon: RailIcon = (props) => (
  <Icon {...props}>
    <rect x="3" y="3.5" width="18" height="17" rx="4.5" fill="currentColor" fillOpacity={DUO} stroke="none" />
    <path d="M3 12h4l2.5-5.5 5 11L17 12h4" />
  </Icon>
);

export const LibraryIcon: RailIcon = (props) => (
  <Icon {...props}>
    <rect x="3" y="4" width="18" height="5" rx="2" />
    <path d="M4.5 9h15v8.5a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3z" fill="currentColor" fillOpacity={DUO} />
    <path d="M10 13h4" />
  </Icon>
);

/** Memory: a small mycelium of linked notes. */
export const MemoryIcon: RailIcon = (props) => (
  <Icon {...props}>
    <path d="M12 12 6.5 6.5M12 12l5.5-5.5M12 12v6" />
    <circle cx="12" cy="12" r="3" fill="currentColor" fillOpacity={DUO} />
    <circle cx="5.5" cy="5.5" r="2" />
    <circle cx="18.5" cy="5.5" r="2" />
    <circle cx="12" cy="19.5" r="2" />
  </Icon>
);

export const BoardIcon: RailIcon = (props) => (
  <Icon {...props}>
    <rect x="3.5" y="4" width="4.75" height="16" rx="2" fill="currentColor" fillOpacity={DUO} />
    <rect x="9.6" y="4" width="4.75" height="10" rx="2" />
    <rect x="15.75" y="4" width="4.75" height="13" rx="2" />
  </Icon>
);

export const PrivateIcon: RailIcon = (props) => (
  <Icon {...props}>
    <rect x="5" y="10.5" width="14" height="10" rx="3" fill="currentColor" fillOpacity={DUO} />
    <path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" />
    <circle cx="12" cy="15.5" r="1.3" fill="currentColor" stroke="none" />
  </Icon>
);

export const MoreIcon: RailIcon = (props) => (
  <Icon {...props}>
    <rect x="4" y="4" width="6.5" height="6.5" rx="2" fill="currentColor" fillOpacity={DUO} />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="2" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="2" />
    <path d="M16.75 13.75v6M13.75 16.75h6" />
  </Icon>
);

export const StoreIcon: RailIcon = (props) => (
  <Icon {...props}>
    <path d="M5 8h14l-1 11.2a2 2 0 0 1-2 1.8H8a2 2 0 0 1-2-1.8z" fill="currentColor" fillOpacity={DUO} />
    <path d="M9 10.5V7a3 3 0 0 1 6 0v3.5" />
  </Icon>
);

export const SettingsIcon: RailIcon = (props) => (
  <Icon {...props}>
    <path d="M4 7h9M18 7h2M4 17h3M12 17h8" />
    <circle cx="15.5" cy="7" r="2.5" fill="currentColor" fillOpacity={DUO} />
    <circle cx="9.5" cy="17" r="2.5" fill="currentColor" fillOpacity={DUO} />
  </Icon>
);

export function DashboardIcon(props: RailIconProps) {
  return <Icon {...props}>
    <rect x="3" y="3" width="10" height="7" rx="2" fill="currentColor" fillOpacity={DUO} />
    <rect x="17" y="3" width="4" height="7" rx="2" />
    <rect x="3" y="14" width="5" height="7" rx="2" />
    <rect x="12" y="14" width="9" height="7" rx="2" />
  </Icon>;
}
