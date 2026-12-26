import { ServiceUnavailableException } from '@nestjs/common';

const messages = {
  session: 'Session verification temporarily unavailable',
  imagesDisabled: 'Image uploads unavailable.',
  imageStorage: 'Could not store the product image.',
} as const;

/** Client-safe descriptions for recoverable failures. Never include an upstream error. */
export class PublicServiceUnavailableException extends ServiceUnavailableException {
  constructor(reason: keyof typeof messages) {
    super(messages[reason]);
  }
}
