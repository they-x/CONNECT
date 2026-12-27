# Reporting a vulnerability

[Send a private security advisory](https://github.com/they-x/CONNECT/security/advisories/new) for suspected vulnerabilities in CONNECT. Maintainers focus on the latest revision of `master`. If private reporting is unavailable, open a public issue asking for a private contact and omit technical details.

Include the revision, component, expected behavior, observed impact and a minimal reproduction on an installation you control. Use synthetic data. Remove credentials, cookies, private keys, backups and identifying information. Please coordinate disclosure with the maintainers.

If a credential was exposed, revoke or rotate it at the issuing service. Removing a post or commit cannot recall copies already downloaded.

## Operator safeguards

Keep the issuer stable, use HTTPS, restrict proxy trust and store SQLite data and authentication secrets outside the checkout. Use invitation-only registration until you have tested your access policies. Back up the database and its corresponding secret together. See the [operations guide](docs/OPERATIONS.md).
