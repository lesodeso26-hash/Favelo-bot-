export function FaveloMascot({ className = "h-10 w-10" }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="faveloBg" x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop stopColor="#0f2942" />
          <stop offset="1" stopColor="#081529" />
        </linearGradient>
        <linearGradient id="faveloRing" x1="4" y1="4" x2="44" y2="44" gradientUnits="userSpaceOnUse">
          <stop stopColor="#22d3ee" />
          <stop offset="0.55" stopColor="#14b8a6" />
          <stop offset="1" stopColor="#22c55e" />
        </linearGradient>
        <linearGradient id="faveloVisor" x1="12" y1="18" x2="36" y2="28" gradientUnits="userSpaceOnUse">
          <stop stopColor="#38bdf8" />
          <stop offset="1" stopColor="#34d399" />
        </linearGradient>
      </defs>
      <circle cx="24" cy="24" r="21" fill="url(#faveloBg)" stroke="url(#faveloRing)" strokeWidth="2.2" />
      {/* Stylized cyber-frog / bot silhouette */}
      <ellipse cx="17.5" cy="17.5" rx="4.5" ry="4.5" fill="#10b981" />
      <ellipse cx="30.5" cy="17.5" rx="4.5" ry="4.5" fill="#10b981" />
      <ellipse cx="24" cy="27" rx="13" ry="9.5" fill="#16a34a" />
      {/* Neon visor */}
      <rect x="12" y="18.5" width="24" height="7" rx="3.5" fill="#061224" stroke="url(#faveloVisor)" strokeWidth="1.6" />
      <circle cx="18.5" cy="22" r="2" fill="#22d3ee" />
      <circle cx="29.5" cy="22" r="2" fill="#34d399" />
      {/* Smile */}
      <path d="M17.5 30.5C20 32.8 28 32.8 30.5 30.5" stroke="#052e16" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function SolanaMark({ className = "h-5 w-5" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id="solGrad" x1="4" y1="26" x2="28" y2="6" gradientUnits="userSpaceOnUse">
          <stop stopColor="#22d3ee" />
          <stop offset="0.5" stopColor="#6366f1" />
          <stop offset="1" stopColor="#34d399" />
        </linearGradient>
      </defs>
      <path d="M8.5 9.5H26.5L23.5 13H5.5L8.5 9.5Z" fill="url(#solGrad)" />
      <path d="M5.5 15.5H23.5L26.5 19H8.5L5.5 15.5Z" fill="url(#solGrad)" />
      <path d="M8.5 21.5H26.5L23.5 25H5.5L8.5 21.5Z" fill="url(#solGrad)" />
    </svg>
  );
}
