export { ConsoleEmailSender } from './ConsoleEmailSender';
export { createEmailSender } from './createEmailSender';
export type { CreateEmailSenderOptions, CreatedEmailSender } from './createEmailSender';
export { ResendEmailSender, EmailError } from './ResendEmailSender';
export type { ResendEmailConfig } from './ResendEmailSender';
export { emailTemplates } from './templates';
export { EmailJobHandlers, EMAIL_JOBS } from './EmailJobHandlers';
export type { OrderConfirmationJobData, OrderStatusUpdateJobData } from './EmailJobHandlers';
