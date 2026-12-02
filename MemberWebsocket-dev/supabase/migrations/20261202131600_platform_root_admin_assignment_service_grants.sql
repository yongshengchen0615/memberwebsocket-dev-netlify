-- Invoker RPCs execute under service_role, not postgres.
-- Grant only the three operations required to stage and confirm LINE assignments.
grant select, insert, update
on platform_private.root_admin_line_assignments
to service_role;
revoke all on platform_private.root_admin_line_assignments from anon, authenticated;
