// The GRP mark: four agents around one shared table. Inlined rather than
// loaded as an image so the blocks take the text color of the active theme.
// The social image has no stylesheet, so it passes an explicit size.
export function GrpMark({ className, size }: { className?: string; size?: number }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <g fill="currentColor">
        <path d="M16 4H39a1 1 0 0 1 1 1V19a1 1 0 0 1 -1 1H5a1 1 0 0 1 -1 -1V16a12 12 0 0 1 12 -12z" />
        <path d="M45 4H48a12 12 0 0 1 12 12V39a1 1 0 0 1 -1 1H45a1 1 0 0 1 -1 -1V5a1 1 0 0 1 1 -1z" />
        <path d="M25 44H59a1 1 0 0 1 1 1V48a12 12 0 0 1 -12 12H25a1 1 0 0 1 -1 -1V45a1 1 0 0 1 1 -1z" />
        <path d="M5 24H19a1 1 0 0 1 1 1V59a1 1 0 0 1 -1 1H16a12 12 0 0 1 -12 -12V25a1 1 0 0 1 1 -1z" />
      </g>
      <circle cx="32" cy="32" r="9" fill="#F2553A" />
    </svg>
  );
}
