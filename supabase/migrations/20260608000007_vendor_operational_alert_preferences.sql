-- Add an explicit user preference for vendor operational alert delivery.
-- Existing profiles default to enabled to preserve current behavior.

alter table public.profiles
  alter column preferences set default
  '{"emailNotifications":true,"smsNotifications":false,"marketingEmails":false,"operationalAlerts":true}'::jsonb;

update public.profiles
set preferences = jsonb_set(
  coalesce(preferences, '{}'::jsonb),
  '{operationalAlerts}',
  'true'::jsonb,
  true
)
where not (coalesce(preferences, '{}'::jsonb) ? 'operationalAlerts');
