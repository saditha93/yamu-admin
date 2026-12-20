ALTER TABLE yamu.push_devices ADD COLUMN language text NOT NULL DEFAULT 'en' CHECK(language IN ('en','si','ta'));

CREATE FUNCTION yamu.bind_push_locale(owner_id uuid,device_token text,previous_token text,locale text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM yamu.bind_push(owner_id,device_token,previous_token,false);
  UPDATE yamu.push_devices SET language=locale WHERE account_id=owner_id AND token=device_token;
END $$;

CREATE FUNCTION public.yamu_claim_localized_push()
RETURNS TABLE(job_id uuid,attempt int,token text,kind text,role text,expires timestamptz,group_id text,language text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT j.job_id,j.attempt,j.token,j.kind,j.role,j.expires,j.group_id,d.language
  FROM public.yamu_claim_push() j JOIN yamu.push_devices d ON d.token=j.token
$$;
REVOKE ALL ON FUNCTION yamu.bind_push_locale(uuid,text,text,text),public.yamu_claim_localized_push() FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='yamu_runtime') THEN
  GRANT EXECUTE ON FUNCTION yamu.bind_push_locale(uuid,text,text,text) TO yamu_runtime;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='service_role') THEN
  GRANT EXECUTE ON FUNCTION public.yamu_claim_localized_push() TO service_role;
 END IF;
END $$;
