import type {
  EmailSender,
  LowStockAlertNotifier,
  SendLowStockAlertInput,
} from '@ecomsaas/application/ports';

export class EmailLowStockAlertNotifier implements LowStockAlertNotifier {
  constructor(private readonly emailSender: EmailSender) {}

  async sendLowStockAlert(input: SendLowStockAlertInput): Promise<void> {
    await this.emailSender.send({
      to: { email: input.recipientEmail, name: input.recipientName },
      subject: `Low stock alert - ${input.storeName}`,
      html: renderLowStockAlertHtml(input),
      text: renderLowStockAlertText(input),
      tags: ['low-stock-alert', 'transactional'],
    });
  }
}

function renderLowStockAlertHtml(input: SendLowStockAlertInput): string {
  const rows = input.products
    .map(
      (product) => `
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #e5e7eb;">${escapeHtml(product.productName)}</td>
          <td style="padding:8px 0;border-bottom:1px solid #e5e7eb;text-align:center;">${product.quantity}</td>
          <td style="padding:8px 0;border-bottom:1px solid #e5e7eb;text-align:center;">${product.threshold}</td>
        </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f5f5f5;font-family:Arial,sans-serif;color:#111827;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td align="center">
          <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden;">
            <tr>
              <td style="padding:24px 32px;background:#111827;color:#ffffff;font-size:20px;font-weight:700;">EcomSaaS</td>
            </tr>
            <tr>
              <td style="padding:32px;">
                <h1 style="margin:0 0 16px;font-size:24px;">Low stock alert</h1>
                <p style="margin:0 0 16px;line-height:1.6;">
                  Hi ${escapeHtml(input.recipientName)},
                  ${input.vendorName ? ` ${escapeHtml(input.vendorName)} has` : ' you have'} products at or below their low-stock threshold in
                  <strong>${escapeHtml(input.storeName)}</strong>.
                </p>
                <p style="margin:0 0 24px;color:#4b5563;line-height:1.6;">
                  Triggered at ${escapeHtml(input.triggeredAt)} for store slug ${escapeHtml(input.storeSlug)}.
                </p>
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
                  <tr>
                    <th style="padding:8px 0;text-align:left;border-bottom:2px solid #d1d5db;color:#6b7280;">Product</th>
                    <th style="padding:8px 0;text-align:center;border-bottom:2px solid #d1d5db;color:#6b7280;">Qty</th>
                    <th style="padding:8px 0;text-align:center;border-bottom:2px solid #d1d5db;color:#6b7280;">Threshold</th>
                  </tr>
                  ${rows}
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

function renderLowStockAlertText(input: SendLowStockAlertInput): string {
  const products = input.products
    .map(
      (product) =>
        `- ${product.productName}: ${product.quantity} left (threshold ${product.threshold})`
    )
    .join('\n');

  return [
    `Low stock alert for ${input.storeName}`,
    `Triggered at: ${input.triggeredAt}`,
    `Store slug: ${input.storeSlug}`,
    '',
    products,
  ].join('\n');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
