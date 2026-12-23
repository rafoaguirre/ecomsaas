'use client';

import Image from 'next/image';
import { useState } from 'react';

export function ThumbnailImage({ src, size, alt }: { src?: string; size: number; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed)
    return alt ? <p className="text-sm text-muted">Image preview unavailable.</p> : null;
  return (
    <Image
      src={src}
      width={size}
      height={size}
      alt={alt}
      unoptimized
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className="aspect-square shrink-0 rounded-lg object-cover"
    />
  );
}
