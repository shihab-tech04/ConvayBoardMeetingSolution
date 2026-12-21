-- Candidate C05 signed transfer boundary. No hosted activation, no bucket
-- creation, no public storage grants and no changes to existing wire receipts.
ALTER TABLE convay_private.studio_runtime_contract ADD COLUMN private_transfer_enabled boolean NOT NULL DEFAULT false;
CREATE FUNCTION public.convay_agenda_transfer_issue(p_root text,p_version int,p_item text,p_kind text,p_upload uuid DEFAULT NULL,p_link uuid DEFAULT NULL,p_tenant uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 q:=jsonb_build_object('root_id',p_root,'version_no',p_version,'tenant_id',p_tenant);
 t:=convay_private.studio_resolve_tenant_context('attachment_read',q);
 IF NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Private transfer not activated' USING ERRCODE='42501'; END IF;
 RETURN convay_private.studio_issue_transfer_ticket(t,p_root,p_version,p_item,p_kind,p_upload,p_link);
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_issue(text,int,text,text,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_issue(text,int,text,text,uuid,uuid,uuid) TO authenticated;

-- A trusted Edge process alone can redeem a ticket. The database derives the
-- actor, tenant, provider path and metadata from the ticket, never browser JSON.
CREATE FUNCTION public.convay_agenda_transfer_claim(p_token text,p_method text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE t uuid; q jsonb;
BEGIN
 IF p_token IS NULL OR p_token !~ '^[0-9a-f]{64}$' OR p_method IS NULL OR p_method NOT IN ('PUT','GET')
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 SELECT x.tenant_id INTO t FROM convay_private.studio_transfer_tickets x
 WHERE x.ticket_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
 IF t IS NULL OR NOT convay_private.studio_tenant_enabled(t) OR NOT EXISTS(SELECT 1 FROM convay_private.studio_runtime_contract WHERE singleton AND private_transfer_enabled)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 q:=convay_private.studio_claim_transfer_ticket(p_token,p_method);
 IF q->>'tenant_id' IS DISTINCT FROM t::text OR NOT convay_private.studio_tenant_enabled(t)
 THEN RAISE EXCEPTION 'Transfer unavailable' USING ERRCODE='42501'; END IF;
 RETURN q;
END $$;
REVOKE ALL ON FUNCTION public.convay_agenda_transfer_claim(text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.convay_agenda_transfer_claim(text,text) TO service_role;
