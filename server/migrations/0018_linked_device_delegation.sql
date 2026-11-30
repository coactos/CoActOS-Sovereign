-- P7: a linked browser is authorised by a **stack credential**, not by a bespoke
-- statement. The phone now issues a DelegationCredential (the VTA's ROOT key
-- delegating the browser's OWN keys) and the instance verifies it against the
-- member's rotation log, so "this browser may act for me" is verifiable by anyone
-- rather than being a row that says "approved".
--
-- The column therefore holds the credential itself; it was `approval`, which held the
-- old `coactos-link/v1` statement + context-key signature.
ALTER TABLE app.linked_devices RENAME COLUMN approval TO delegation;