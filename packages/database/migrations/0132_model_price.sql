ALTER TABLE "app"."agent_model_catalog" ADD COLUMN "price_check_at" bigint;
--> statement-breakpoint
ALTER TABLE "jobs"."task_wake" DROP CONSTRAINT "task_wake_start_reason",
 ADD CONSTRAINT "task_wake_start_reason" CHECK ("jobs"."task_wake"."start_reason" in ('model_price', 'no_agent', 'no_match', 'model_missing', 'model_blocked', 'too_expensive', 'device_never', 'device_silent', 'device_signed_out', 'device_outdated', 'device_blocked', 'device_preview', 'device_error', 'device_unsuited', 'paused', 'agent_budget', 'nothing_to_do', 'review', 'deferred', 'task_removed', 'preview_outdated', 'preview_expired', 'repository_changed', 'off', 'changed', 'stopped', 'budget_exhausted', 'time_limit', 'module_disabled', 'start_forbidden', 'costs_forbidden', 'archived', 'operator_not_owner', 'storage_changed', 'no_model', 'connect_balance', 'wallet_balance', 'site_cap', 'organization_limit', 'spending', 'approver', 'installation_disabled', 'installation_paused', 'key_missing', 'key_untested', 'provider_access', 'provider_balance', 'provider_limit', 'key_limit', 'operator_only', 'wallet_in_use', 'rate_missing', 'limit_missing', 'settings_invalid', 'model_price_changed', 'service_never', 'service_silent', 'service_key', 'computer_disabled', 'not_bound', 'not_paired', 'pairing_expired', 'payer', 'acceptance_unknown', 'catalog_missing', 'provider_busy', 'model_unavailable', 'service_busy', 'waiting', 'device_loading', 'device_limit', 'own_computer', 'cloud_unreleased', 'connect_unreleased', 'relay_unavailable', 'agent_reserved', 'busy', 'refused', 'unavailable'));
--> statement-breakpoint
ALTER TABLE "app"."chat_turn" DROP CONSTRAINT "chat_turn_reason",
 ADD CONSTRAINT "chat_turn_reason" CHECK (reason in ('model_price','interrupted','unavailable','forbidden','limit_reached','not_shared','invalid_response'));
--> statement-breakpoint
ALTER TABLE "data"."answer_lab" DROP CONSTRAINT "lab_reason",
 ADD CONSTRAINT "lab_reason" CHECK ("data"."answer_lab"."reason" in ('model_price','cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup'));
--> statement-breakpoint
ALTER TABLE "data"."answer_lab_check" DROP CONSTRAINT "lab_check_reason",
 ADD CONSTRAINT "lab_check_reason" CHECK ("data"."answer_lab_check"."reason" in ('model_price','cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup'));
--> statement-breakpoint
ALTER TABLE "jobs"."answer_lab" DROP CONSTRAINT "lab_job_reason",
 ADD CONSTRAINT "lab_job_reason" CHECK ("jobs"."answer_lab"."reason" in ('model_price','cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup'));
--> statement-breakpoint
ALTER TABLE "jobs"."answer_lab_part" DROP CONSTRAINT "lab_part_reason",
 ADD CONSTRAINT "lab_part_reason" CHECK ("jobs"."answer_lab_part"."reason" in ('model_price','cancelled','expired','no_access','unreachable','no_text','invalid_response','unknown_receipt','interrupted','provider_setup'));
--> statement-breakpoint
ALTER TABLE "jobs"."competitor_study" DROP CONSTRAINT "study_reason",
 ADD CONSTRAINT "study_reason" CHECK (reason in ('model_price','no_access','no_data','robots','throttled','deadline','interrupted','gateway_off','invalid_response','unknown_receipt'));
--> statement-breakpoint
ALTER TABLE "data"."competitor_study_result" DROP CONSTRAINT "study_text_reason",
 ADD CONSTRAINT "study_text_reason" CHECK (reason in ('model_price','no_access','no_data','robots','throttled','deadline','interrupted','gateway_off','invalid_response','unknown_receipt'));
