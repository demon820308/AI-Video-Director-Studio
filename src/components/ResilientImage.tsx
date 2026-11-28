import { useEffect, useState } from 'react';
import { Clapperboard } from 'lucide-react';

interface ResilientImageProps {
  src?: string;
  alt: string;
  title?: string;
  subtitle?: string;
  className?: string;
  aspectClass?: string;
}

export function ResilientImage({
  src,
  alt,
  title,
  subtitle,
  className = '',
  aspectClass = 'aspect-video',
}: ResilientImageProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`relative flex flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-[#EEF1F5] to-[#E2E7EE] text-[#475569] ${aspectClass} ${className}`}
        role="img"
        aria-label={alt}
      >
        <Clapperboard className="h-6 w-6 text-[#64748B] mb-2" strokeWidth={1.6} />
        <span className="text-xs font-medium text-[#334155] px-3 text-center truncate max-w-full">
          {title || alt}
        </span>
        {subtitle && (
          <span className="text-[11px] text-[#64748B] mt-0.5 px-3 text-center truncate max-w-full">
            {subtitle}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className={`relative overflow-hidden bg-[#E5E7EB] ${aspectClass} ${className}`}>
      <img
        src={src}
        alt={alt}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="h-full w-full object-cover transition-transform duration-300"
      />
    </div>
  );
}
