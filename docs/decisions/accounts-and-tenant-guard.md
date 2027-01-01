# Company guard, passwords and audit

**Problem.** Companies share one database, so a query that forgets the company must fail everywhere. Sign-ins and account changes must leave a record that holds no secrets.

**Options.**
- For populate (loading a referenced record by id), let the guard accept any lookup by a list of ids, or make each populate say it skips the guard.
- For temporary passwords issued before they could expire: expire them at once, never, or some days after the upgrade.

**Choice.**
- The guard is on in every mode. A query must name `orgId` as a value or `$in`. `aggregate` must start by matching it and may not use `$lookup`, `$unionWith`, `$graphLookup`, `$out` or `$merge`. Every `bulkWrite` operation must name it.
- The only bypass is `skipOrgFilter: true`. It is used by: the startup job that finishes interrupted files, the startup job that dates old temporary passwords (both cover every company), and `fromParent()`, which populate uses because the ids come from a record already read with its company.
- A temporary password lasts 7 days. Older ones get 7 days from the first start after the upgrade. Owners are left out, because nobody can reset an owner. Ownership cannot pass to someone on a temporary password.
- Common passwords are refused when a password is set, never at sign-in.
- Failed sign-ins are recorded only for a company that exists, with the account id when there is one, and never with anything that was typed.
- `JWT_SECRET` needs 32 characters or more, checked at startup. Tokens are HS256 only.
- A notification names its group only by id and name, and only while the person is an active member. This is checked each time it is sent, not when it is made. The list of groups a person may join holds no AI settings, and the reply to archiving a group or passing it on holds only its id, owner and state, because company admins do this for groups they are not in.
- Audit actions: `auth.login`, `auth.login_failed`, `auth.password_changed`, `auth.logout`, `group.member_added`, `group.member_joined`, `group.ownership_transferred`, `document.deleted`.

**Trade-off.** A new populate of a tenant model needs `fromParent()`, or it fails. The password list is short. A group join costs a second access check.

**Revisit when** a query really has to read across companies or collections, or there is a way to reset an owner's password.
