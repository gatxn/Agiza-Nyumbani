# Third-party notices

Agiza Nyumbani is built from the reused components below. Each keeps its own
licence; this file records them so the project can show it complies. Versions
are the exact ones pinned in `requirements.txt` / `requirements-dev.txt`.
Copyright lines are taken from each package's own LICENSE file (checked
2026-12-07). Full licence texts ship inside every installed package
(`site-packages/<name>-<version>.dist-info/licenses/`).

## Python packages installed from PyPI

| Component | Version | Licence | Copyright | Source |
|---|---|---|---|---|
| FastAPI | 0.141.1 | MIT | © 2018 Sebastián Ramírez | https://github.com/fastapi/fastapi |
| Starlette | 1.6.0 | BSD-3-Clause | © 2018 Encode OSS Ltd | https://github.com/Kludex/starlette |
| Uvicorn | 0.52.4 | BSD-3-Clause | © 2017-present Encode OSS Ltd | https://github.com/Kludex/uvicorn |
| Pydantic | 2.13.4 | MIT | © 2017-present Pydantic Services Inc. and individual contributors | https://github.com/pydantic/pydantic |
| pydantic-core (dependency of Pydantic) | 2.46.4 | MIT | © 2022 Samuel Colvin | https://github.com/pydantic/pydantic-core |
| python-dotenv | 1.2.3 | BSD-3-Clause | © 2014 Saurabh Kumar, 2013 Ted Tieken, 2013 Jacob Kaplan-Moss | https://github.com/theskumar/python-dotenv |
| psycopg (with psycopg-binary) | 3.3.4 | LGPL-3.0-only | © The Psycopg Team | https://github.com/psycopg/psycopg |
| psycopg-pool | 3.3.1 | LGPL-3.0-only | © The Psycopg Team | https://github.com/psycopg/psycopg |
| python-multipart | 0.0.32 | Apache-2.0 | python-multipart contributors | https://github.com/Kludex/python-multipart |
| cryptography | 50.0.2 | Apache-2.0 OR BSD-3-Clause | © Individual contributors (Python Cryptographic Authority) | https://github.com/pyca/cryptography |
| PyJWT | 2.15.1 | MIT | © 2015-2022 José Padilla | https://github.com/jpadilla/pyjwt |
| HTTPX (tests only) | 0.28.1 | BSD-3-Clause | © 2019 Encode OSS Ltd | https://github.com/encode/httpx |

### Libraries bundled inside psycopg-binary

The `psycopg-binary` wheel ships compiled copies of:

- **libpq** (PostgreSQL client library), PostgreSQL Licence, © The PostgreSQL Global Development Group, https://www.postgresql.org/about/licence/
- **OpenSSL 3**, Apache-2.0, © The OpenSSL Project Authors, https://openssl-library.org/source/license/

### What the licences require here

- **MIT, BSD-3-Clause, Apache-2.0:** keep the copyright and licence notices
  when the software is redistributed. None of the Apache-licensed packages
  ships a NOTICE file, so there is no NOTICE text to carry over.
- **LGPL-3.0 (psycopg, psycopg-pool):** the packages are used unmodified and
  loaded as separate libraries. Running the app on our own server is not
  distribution. If a built image or a bundle that contains them is ever handed
  to someone else, include the LGPL-3.0 and GPL-3.0 texts and point to the
  psycopg source above, so the library can be replaced or rebuilt.
- This repository itself does not contain any of these packages' code; they
  are installed by `pip install -r requirements.txt`.

## Loaded by the browser

| Component | Licence / terms | Notes |
|---|---|---|
| Google Identity Services script (`https://accounts.google.com/gsi/client`) | Google APIs Terms of Service | Loaded from Google for "Continue with Google". Google does not support self-hosting it. |
| Plus Jakarta Sans, JetBrains Mono (Google Fonts) | SIL Open Font License 1.1 | Loaded from fonts.googleapis.com, not redistributed. |
| Product photos in the seed data (images.unsplash.com links) | Unsplash Licence | Free to use, including commercially; credit is appreciated but not required. |

## Hosted services (used over their APIs, not installed)

| Service | Used for | Terms |
|---|---|---|
| Supabase (PostgreSQL) | Database | https://supabase.com/terms |
| Resend | Verification and password-reset email | https://resend.com/legal/terms-of-service |
| Google Identity (OAuth 2.0 / OpenID Connect) | Sign-in with Google | https://developers.google.com/terms |
| AzamPay | Mobile-money payments | Merchant agreement with AzamPay |
| Pesapal | Hosted checkout: mobile money and cards (sandbox now) | Pesapal developer terms (sandbox); merchant agreement with Pesapal for live payments |
| Render | Hosting the Docker image (free web service) | https://render.com/terms |

## Not covered by this file

The photographs in `images/` (landing page, logo, favicon) are project assets
supplied by the owner. They are not covered by the MIT licence of the code;
confirm you have the right to use them before reusing or redistributing them.
