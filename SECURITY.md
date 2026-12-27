# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in this project, please report it responsibly.

**Email:** [hey@rafaeloaguirre.com](mailto:hey@rafaeloaguirre.com)

Please include:

- A description of the vulnerability
- Steps to reproduce the issue
- Any relevant logs or screenshots

I will acknowledge receipt within 48 hours and provide an estimated timeline for a fix.

## Scope

This policy applies to the EcomSaaS monorepo and all packages within it.

## Security Measures

- **Authentication**: Supabase Auth with JWT token verification
- **Authorization**: Role-based access control (RBAC) with server-controlled role assignment via `app_metadata`
- **API Protection**: Helmet security headers, CORS allowlist, global rate limiting
- **Payment Security**: Stripe webhook signature verification, no raw card data handled (PCI-compliant via Stripe Elements)
- **Secret Management**: CI secret scanning via Gitleaks, environment-based secrets with Infisical support
- **Database**: Row-Level Security (RLS) policies on all tables, column-level restrictions on sensitive fields

## Checking secret detection

CI loads the built-in Gitleaks rules alongside the repository's narrow placeholder exceptions.
After the commit scan, the same binary must accept clean input and flag a synthetic credential.
To repeat this check with Gitleaks on your path and Python 3.12+, run
`python3 -I -B scripts/ops/tests/check-gitleaks.py`. Keep real findings private and rotate exposed credentials immediately.
