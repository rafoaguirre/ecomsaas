import { it, expect } from 'vitest';
import { CreateStoreRequestSchema } from '@ecomsaas/validation/schemas';
import { ZodValidationPipe } from './zod-validation.pipe';
it('reports a safe first issue for each nested field', () => {
  const pipe = new ZodValidationPipe(CreateStoreRequestSchema);
  expect(() => pipe.transform({ address: { city: '' }, email: 'invalid' })).toThrow(
    expect.objectContaining({
      fieldErrors: expect.objectContaining({
        'address.city': expect.any(String),
        email: expect.any(String),
      }),
    })
  );
});
