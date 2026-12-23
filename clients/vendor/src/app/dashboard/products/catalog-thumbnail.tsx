import { thumbnailSource } from '@/lib/catalog-image';
import { ThumbnailImage } from './thumbnail-image';

export function CatalogThumbnail({
  images,
  size = 52,
  alt = '',
}: {
  images: unknown;
  size?: number;
  alt?: string;
}) {
  const src = thumbnailSource(images);
  if (!src && !alt) return null;
  return <ThumbnailImage key={src} src={src} size={size} alt={alt} />;
}
