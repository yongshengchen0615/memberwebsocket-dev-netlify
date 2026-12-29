-- #449 activates dates only. Neither settings nor the delivery worker for
-- new membership and referral rewards are callable in this release.
-- The original tier rewards, membership join and friend RPCs are unchanged.
REVOKE ALL ON FUNCTION public.platform_admin_membership_reward_settings(uuid,text,timestamptz,integer,jsonb),
 public.platform_root_native_membership_reward_settings(text,text,jsonb),
 public.platform_claim_membership_reward_notices(uuid,integer),
 public.platform_read_membership_reward_notice(uuid,uuid,integer),
 public.platform_finish_membership_reward_notice(uuid,uuid,integer,text)
 FROM PUBLIC,anon,authenticated,service_role;
NOTIFY pgrst,'reload schema';
