import { describe, it, expect } from 'vitest';
import { UserAccountModel } from './UserAccountModel';
import { AccountTier, AccountStatus, UserRole, VerificationStatus } from '../enums';

describe('UserAccountModel', () => {
  const validInput = {
    id: 'user-1',
    email: 'test@example.com',
    fullName: 'Test User',
    role: UserRole.Customer,
  };

  describe('create', () => {
    it('creates a model with defaults', () => {
      const user = UserAccountModel.create(validInput);

      expect(user.id).toBe('user-1');
      expect(user.email).toBe('test@example.com');
      expect(user.fullName).toBe('Test User');
      expect(user.role).toBe('Customer');
      expect(user.defaultLocale).toBe('en');
      expect(user.accountTier).toBe(AccountTier.GeneralUser);
      expect(user.accountStatus).toBe(AccountStatus.Active);
      expect(user.verificationStatus).toBe(VerificationStatus.Unverified);
      expect(user.stripeCustomerId).toBeNull();
      expect(user.marketingConsent).toBe(false);
      expect(user.agreementAccepted).toBe(false);
      expect(user.preferences).toEqual({
        emailNotifications: true,
        smsNotifications: false,
        marketingEmails: false,
        operationalAlerts: true,
      });
    });

    it('throws on missing email', () => {
      expect(() => UserAccountModel.create({ ...validInput, email: '' })).toThrow(
        'User email is required'
      );
    });

    it('throws on invalid email format', () => {
      expect(() => UserAccountModel.create({ ...validInput, email: 'not-an-email' })).toThrow(
        'User email'
      );
    });

    it('throws on missing full name', () => {
      expect(() => UserAccountModel.create({ ...validInput, fullName: '' })).toThrow(
        'User full name is required'
      );
    });
  });

  describe('fromData', () => {
    it.each(['', '   '])(
      'allows a stored missing name %j and preserves other fields',
      (fullName) => {
        const persisted = UserAccountModel.create(validInput).toData();
        const profile = UserAccountModel.fromData({ ...persisted, fullName });
        expect(profile.fullName).toBe('');
        const edited = profile
          .updatePreferences({ smsNotifications: true })
          .editDetails({ defaultLocale: 'fr' });
        expect(edited.fullName).toBe('');
        expect(edited.updateFullName('  Alex  ').fullName).toBe('Alex');
        expect(profile.preferences.smsNotifications).toBe(false);
        expect(() => profile.updateFullName(fullName)).toThrow('User full name is required');
        expect(() => UserAccountModel.create({ ...validInput, fullName })).toThrow(
          'User full name is required'
        );
      }
    );
    it('still rejects malformed stored profiles', () => {
      const persisted = UserAccountModel.create(validInput).toData();
      expect(() => UserAccountModel.fromData({ ...persisted, fullName: '', email: 'bad' })).toThrow(
        'User email'
      );
      expect(() =>
        UserAccountModel.fromData({ ...persisted, fullName: null as unknown as string })
      ).toThrow('User full name must be a string');
    });

    it('reconstitutes from persisted data', () => {
      const now = new Date();
      const user = UserAccountModel.fromData({
        ...validInput,
        defaultLocale: 'fr',
        accountTier: AccountTier.BasicMerchant,
        accountStatus: AccountStatus.Active,
        verificationStatus: VerificationStatus.Verified,
        stripeCustomerId: 'cus_123',
        marketingConsent: true,
        agreementAccepted: true,
        preferences: {
          emailNotifications: false,
          smsNotifications: true,
          marketingEmails: true,
          operationalAlerts: false,
        },
        metadata: { key: 'value' },
        createdAt: now,
        updatedAt: now,
      });

      expect(user.id).toBe('user-1');
      expect(user.accountTier).toBe(AccountTier.BasicMerchant);
      expect(user.stripeCustomerId).toBe('cus_123');
    });
  });

  describe('mutations', () => {
    it('updateFullName returns new instance', () => {
      const user = UserAccountModel.create(validInput);
      const updated = user.updateFullName('New Name');

      expect(updated.fullName).toBe('New Name');
      expect(user.fullName).toBe('Test User');
      expect(updated).not.toBe(user);
    });

    it('updateRole returns new instance', () => {
      const user = UserAccountModel.create(validInput);
      const updated = user.updateRole(UserRole.Vendor);
      expect(updated.role).toBe(UserRole.Vendor);
    });

    it('updateAccountStatus returns new instance', () => {
      const user = UserAccountModel.create(validInput);
      const updated = user.updateAccountStatus(AccountStatus.Suspended);
      expect(updated.accountStatus).toBe(AccountStatus.Suspended);
    });

    it('updatePreferences merges with existing', () => {
      const user = UserAccountModel.create(validInput);
      const updated = user.updatePreferences({ smsNotifications: true });

      expect(updated.preferences).toEqual({
        emailNotifications: true,
        smsNotifications: true,
        marketingEmails: false,
        operationalAlerts: true,
      });
    });
  });
});
