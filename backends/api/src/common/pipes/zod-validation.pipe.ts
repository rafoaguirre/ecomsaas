import { BadRequestException, type PipeTransform } from '@nestjs/common';
import { safeValidateSchema } from '@ecomsaas/validation/helpers';

type Schema = Parameters<typeof safeValidateSchema>[0];

export class FieldValidationException extends BadRequestException {
  constructor(readonly fieldErrors: Record<string, string>) {
    super('Check the highlighted fields.');
  }
}

export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema: Schema) {}

  transform(value: unknown) {
    const result = safeValidateSchema(this.schema, value);

    if (!result.success) {
      // Custom schema messages and unrecognized keys can contain submitted data.
      const errors: Record<string, string> = Object.create(null);
      for (const issue of result.error.issues) {
        const field = issue.path.join('.');
        if (!/^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z0-9_]+)*$/.test(field) || errors[field]) continue;
        switch (issue.code) {
          case 'too_small':
            errors[field] = 'Enter a longer or larger value.';
            break;
          case 'too_big':
            errors[field] = 'Enter a shorter or smaller value.';
            break;
          case 'invalid_format':
            errors[field] = 'Check the format of this field.';
            break;
          default:
            errors[field] = 'Enter a valid value.';
        }
      }
      throw new FieldValidationException(errors);
    }

    return result.data;
  }
}
