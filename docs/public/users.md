# Managing people

The operator of the installation manages its accounts. Owners of organizations manage only their own team.

| Action               | Effect                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Block                | Sign-in, sessions and keys end at once. Schedules and agents of this person pause. Their open invitations are withdrawn. Purchases under way finish. |
| Unblock              | The person can sign in again with the same rights and the allowance last set by the organization. Earlier sessions and keys stay ended.              |
| End all sessions     | The person has to sign in again on every device.                                                                                                     |
| Send a password link | The person receives a link by email. It works once within one hour. The operator never sees it.                                                      |
| Delete               | The account ends for good. Orders, receipts and history stay without name and address.                                                               |
| Invite               | The person receives a link to one organization by email.                                                                                             |
| Give credit          | The amount goes to an organization, never to a person. At most €500 per booking.                                                                     |

- **Second step → Reset** lets a person in again who lost phone and spare codes. It needs a reason and ends all sessions. Make sure that it really is this person asking.
- New accounts need an invitation until you [let people sign up](installation.md#let-people-sign-up).
- The operator sees administrative data: organizations, roles, last sign-in and spending. Passwords, keys, IP addresses and mailed links are never shown.
- The operator cannot block or delete their own account. An owner is deleted only after the ownership was transferred.
- Password links and invitations need a [mail server](installation.md#email-delivery). Without one the action answers with `mail_unavailable`.
- A deleted organization that still has purchased balance appears under **Organizations**. Refund the amount or approve the deletion with a reason.
- Credit is available once billing is released for the installation.
- Every action is recorded with person, time and reason. Credit and invitations also appear in the activity of the organization.
