# Upstream baseline

Private fork of [Atomic CRM v2.2.0](https://github.com/marmelab/atomic-crm/tree/7ebab3fdc99f6af907fe228bc5b0f28471747b18). The entire upstream commit and its parents are retained. See the root LICENSE.md for the MIT notice.

To review future changes, add https://github.com/marmelab/atomic-crm.git as the upstream remote and fetch the proposed revision. Review migrations, tooling, workflow permissions and behavior before merging. Never push CRM changes to upstream.

The upstream demo deployment and comment-triggered Claude workflow are inactive here. The upstream CI checks use read-only repository contents. The development keys and signing material in the upstream test harness are local fixtures only. Do not reuse them on hosted services. Never point upstream browser tests at production. They reset the database and auth users.
