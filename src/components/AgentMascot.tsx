/** The ADE agent mascot: the logo's hexagon with eyes and the prompt as its mouth. */
export default function AgentMascot({ dim }: { dim: boolean }) {
  return (
    <svg className="tab-mascot" width="14" height="14" viewBox="0 0 120 128" role="img" aria-label="Agent"
      style={{ opacity: dim ? 0.6 : 1, flexShrink: 0 }}>
      <path d="M60 18 L98.1 40 V84 L60 106 L21.9 84 V40 Z" fill="#FFFFFF" stroke="#0F0F10" strokeWidth="5" strokeLinejoin="round" />
      <circle cx="60" cy="18" r="6" fill="#0F0F10" />
      <circle cx="98.1" cy="84" r="6" fill="#0F0F10" />
      <circle cx="21.9" cy="84" r="6" fill="#FF5A1F" />
      <rect x="43" y="44" width="8" height="13" rx="4" fill="#0F0F10" />
      <rect x="69" y="44" width="8" height="13" rx="4" fill="#0F0F10" />
      <path d="M47 66 L56 73 L47 80" fill="none" stroke="#0F0F10" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="59.5" y="76" width="14" height="5" rx="2.5" fill="#FF5A1F" />
    </svg>
  );
}
