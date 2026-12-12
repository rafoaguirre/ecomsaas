import type { NotFoundError } from '@ecomsaas/domain';
import { type UserAccountModel, type Result, ok, err } from '@ecomsaas/domain';
import type { UserRepository } from '../../ports';

export interface UpdateUserInput {
  id: string;
  fullName?: string;
  defaultLocale?: string;
  preferences?: {
    emailNotifications?: boolean;
    smsNotifications?: boolean;
    marketingEmails?: boolean;
    operationalAlerts?: boolean;
  };
  metadata?: Record<string, unknown>;
}

export class UpdateUser {
  constructor(private readonly userRepository: UserRepository) {}

  async execute(input: UpdateUserInput): Promise<Result<UserAccountModel, NotFoundError | Error>> {
    const findResult = await this.userRepository.findById(input.id);

    if (findResult.isErr()) {
      return err(findResult.error);
    }

    let user = findResult.value;

    if (input.fullName !== undefined) {
      user = user.updateFullName(input.fullName);
    }

    if (input.preferences !== undefined) {
      user = user.updatePreferences(input.preferences);
    }

    user = user.editDetails(input);
    const saveResult = await this.userRepository.save(user);

    if (saveResult.isErr()) {
      return err(saveResult.error);
    }

    return ok(saveResult.value);
  }
}
