-- Synthetic PostgreSQL fixture. Never run against production.
INSERT INTO public.user_profiles(user_id,display_name,account_role,account_status) VALUES
 ('10000000-0000-0000-0000-000000000001','Viewer','user','active'),
 ('10000000-0000-0000-0000-000000000002','Other','user','active'),
 ('10000000-0000-0000-0000-000000000003','Legacy','super_admin','active');
INSERT INTO convay_private.tenants VALUES
 ('20000000-0000-0000-0000-000000000001','A','active'),
 ('20000000-0000-0000-0000-000000000002','B','active');
INSERT INTO convay_private.tenant_memberships VALUES
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','active',NULL,'member',1),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','active',NULL,'member',1);
INSERT INTO convay_private.fixture_permissions VALUES
 ('10000000-0000-0000-0000-000000000001','rep_meeting'),
 ('10000000-0000-0000-0000-000000000001','rep_attendance'),
 ('10000000-0000-0000-0000-000000000001','rep_governance'),
 ('10000000-0000-0000-0000-000000000001','rep_decisions');
INSERT INTO public.convay_entity_records(entity_key,record_id,tenant_id,payload) VALUES
 ('bms.meetings','m1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","meeting_title":"Board A","committee":"Board","meeting_date":"2026-12-20","mode":"Virtual","approval_status":"Completed","virtual_link":"secret"}'),
 ('bms.meetings','m2','20000000-0000-0000-0000-000000000001','{"meeting_id":"M2","meeting_title":"Board B","committee":"Other","meeting_date":"2026-12-21","mode":"Physical","approval_status":"Scheduled"}'),
 ('bms.meetings','foreign','20000000-0000-0000-0000-000000000002','{"meeting_id":"FX","meeting_title":"Foreign","committee":"Board"}'),
 ('bms.meetings','legacy',NULL,'{"meeting_id":"L","meeting_title":"Legacy"}'),
 ('bms.participants','p1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","user_id":"person1","email":"secret"}'),
 ('bms.participants','p2','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","user_id":"person1"}'),
 ('bms.participants','p3','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","user_id":"person2"}'),
 ('bms.quorum','q1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","quorum_met":"Yes","recorded_at":"2026-12-20T10:00:00Z"}'),
 ('bms.quorum','q2','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","quorum_met":"No","recorded_at":"2026-12-20T11:00:00Z"}'),
 ('bms.govbodies','g1','20000000-0000-0000-0000-000000000001','{"body_id":"B1","body_name":"Board","status":"Active"}'),
 ('bms.resolutions','r1','20000000-0000-0000-0000-000000000001','{"meeting_id":"M1","approval_status":"Adopted","resolution_text":"secret"}'),
 ('bms.decisions','d1','20000000-0000-0000-0000-000000000001','{"decision_id":"D1","decision_title":"Decision","source_meeting":"M1","financial_impact":"BDT 100","implementation_status":"Completed"}'),
 ('bms.decisions','d2','20000000-0000-0000-0000-000000000001','{"decision_id":"D2","source_meeting":"M2","financial_impact":" n/a ","implementation_status":"Pending"}'),
 ('bms.actionitems','a1','20000000-0000-0000-0000-000000000001','{"source_decision":"D1","due_date":"2026-12-01","implementation_status":"Open"}'),
 ('bms.actionitems','a2','20000000-0000-0000-0000-000000000001','{"source_decision":"D1","due_date":"2026-12-01","implementation_status":"Closed"}'),
 ('bms.actionitems','a3','20000000-0000-0000-0000-000000000001','{"source_decision":"D1","due_date":"2026-02-30","implementation_status":"Open"}');

