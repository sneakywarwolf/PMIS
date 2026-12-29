'use strict';
// Desktop-only database rules, applied at every start; PMIS itself is unchanged.
// Reports print Tester, Team Lead and AVP contact details. The single user is the Tester. PMIS only lets a Tester be given a
// Team Lead, so here the newest active Team Lead saved under Report Contacts is assigned to the local Admin. The AVP is that Team Lead's
// Manager, exactly as in PMIS.
module.exports = [
  // The local account is found by this name at every start, so it cannot be renamed or demoted.
  `CREATE OR REPLACE FUNCTION pmis_desktop_keep_admin() RETURNS trigger LANGUAGE plpgsql AS $$
   BEGIN
     IF OLD.username = 'admin' THEN
       NEW.username := 'admin';
       NEW.role := 'ADMIN';
     END IF;
     RETURN NEW;
   END $$`,
  `DROP TRIGGER IF EXISTS pmis_desktop_keep_admin ON users`,
  `CREATE TRIGGER pmis_desktop_keep_admin BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION pmis_desktop_keep_admin()`,
  `CREATE OR REPLACE FUNCTION pmis_desktop_assign_lead() RETURNS trigger LANGUAGE plpgsql AS $$
   DECLARE me text; lead text;
   BEGIN
     SELECT id INTO me FROM users WHERE username = 'admin';
     SELECT id INTO lead FROM users WHERE role = 'TEAM_LEAD' AND is_active AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1;
     UPDATE users SET assigned_tl_id = lead WHERE id = me AND assigned_tl_id IS DISTINCT FROM lead;
     -- Projects with no real Team Lead (their lead is the Admin, or a removed one) take the current one.
     UPDATE projects SET tl_id = COALESCE(lead, me)
      WHERE tl_id IN (SELECT id FROM users WHERE id = me OR NOT is_active OR deleted_at IS NOT NULL OR role <> 'TEAM_LEAD')
        AND tl_id IS DISTINCT FROM COALESCE(lead, me);
     RETURN NULL;
   END $$`,
  `DROP TRIGGER IF EXISTS pmis_desktop_assign_lead ON users`,
  `CREATE TRIGGER pmis_desktop_assign_lead AFTER INSERT OR UPDATE OF role, is_active, deleted_at ON users
   FOR EACH STATEMENT EXECUTE FUNCTION pmis_desktop_assign_lead()`,
];
