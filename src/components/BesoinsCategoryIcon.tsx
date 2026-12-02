import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

export function EnseignantsIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <rect x="4" y="5" width="29" height="21" rx="2" />
      <path d="M10 32h17M18.5 26v6" />
      <circle cx="37" cy="13" r="4" />
      <path d="M37 17v12m0-8-7 5m7-5 5 4M37 29l-5 12m5-12 6 12" />
      <path d="m30 25-5-4" />
    </svg>
  );
}

export function TablesBancsIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {/* Table à gauche, au premier plan */}
      <path d="M4 19h25v5H4z" />
      <path d="M7 24v16m19-16v16" />
      {/* Chaise distincte à droite, légèrement en retrait */}
      <path d="M34 8v19h9V8" />
      <path d="M32 27h13v4H32z" />
      <path d="M34 31v9m9-9v9" />
    </svg>
  );
}

export function ManuelsIcon(props: IconProps) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <path d="M24 12C18 7 10 7 4 10v28c7-3 14-2 20 3" />
      <path d="M24 12c6-5 14-5 20-2v28c-7-3-14-2-20 3" />
      <path d="M24 12v29" />
      <path d="M9 16c4-1 8 0 11 2M9 22c4-1 8 0 11 2M39 16c-4-1-8 0-11 2m11 4c-4-1-8 0-11 2" />
    </svg>
  );
}
