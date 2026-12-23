'use client';

import type { catalogImage } from '@ecomsaas/api-client';
import Image from 'next/image';
import { useState } from 'react';

export function ProductImage({
  image,
  alt,
  sizes,
  className,
}: {
  image: ReturnType<typeof catalogImage>;
  alt: string;
  sizes: string;
  className: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!image || image.src === failedSrc) {
    return (
      <svg
        className="h-1/3 w-1/3 max-h-24 max-w-24 text-neutral-300"
        aria-hidden="true"
        fill="none"
        viewBox="0 0 24 24"
        stroke="currentColor"
        strokeWidth={1}
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.41a2.25 2.25 0 013.182 0l2.909 2.91m-18 3.75h16.5a1.5 1.5 0 001.5-1.5V6a1.5 1.5 0 00-1.5-1.5H3.75A1.5 1.5 0 002.25 6v12a1.5 1.5 0 001.5 1.5z"
        />
      </svg>
    );
  }
  return (
    <Image
      {...image}
      alt={alt}
      fill
      sizes={sizes}
      className={className}
      onError={() => setFailedSrc(image.src)}
    />
  );
}
