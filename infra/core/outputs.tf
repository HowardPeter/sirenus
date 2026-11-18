output "ingest_url" {
  description = "Full ingest URL (POST, SigV4 execute-api). Same value as the adapter's INGEST_URL."
  value       = "${aws_apigatewayv2_stage.default.invoke_url}${local.ingest_path}"
}

output "api_id" {
  description = "Core HTTP API id."
  value       = aws_apigatewayv2_api.core.id
}

output "adapter_function_name" {
  description = "cloudwatch-adapter Lambda name."
  value       = aws_lambda_function.fn["cloudwatch-adapter"].function_name
}

output "ingest_function_name" {
  description = "ingest Lambda name."
  value       = aws_lambda_function.fn["ingest"].function_name
}

output "adapter_log_group_name" {
  description = "Adapter log group (incident_event_sent lines)."
  value       = aws_cloudwatch_log_group.fn["cloudwatch-adapter"].name
}

output "ingest_log_group_name" {
  description = "Ingest log group (incident_event_received lines)."
  value       = aws_cloudwatch_log_group.fn["ingest"].name
}

output "adapter_failure_queue_url" {
  description = "SQS on-failure destination for the adapter's async invokes (lost pages land here)."
  value       = aws_sqs_queue.adapter_failures.url
}

output "page_alarm_rule_name" {
  description = "EventBridge rule that routes page alarm state changes to the adapter."
  value       = aws_cloudwatch_event_rule.page_alarms.name
}

output "ack_url" {
  description = "Full ack URL (POST, SigV4 execute-api)."
  value       = "${aws_apigatewayv2_stage.default.invoke_url}${local.ack_path}"
}

output "table_name" {
  description = "M3 incidents table name."
  value       = aws_dynamodb_table.main.name
}

output "table_arn" {
  description = "M3 incidents table ARN."
  value       = aws_dynamodb_table.main.arn
}

output "state_machine_arn" {
  description = "Escalation state machine ARN."
  value       = aws_sfn_state_machine.escalation.arn
}

output "state_machine_log_group_name" {
  description = "Escalation state machine log group (ERROR level, no execution data)."
  value       = aws_cloudwatch_log_group.sfn.name
}

output "m3_function_names" {
  description = "M3 Lambda names by function key."
  value       = { for k in local.m3_new_functions : k => aws_lambda_function.fn[k].function_name }
}

output "m3_log_group_names" {
  description = "M3 Lambda log groups by function key."
  value       = { for k in local.m3_new_functions : k => aws_cloudwatch_log_group.fn[k].name }
}

output "roster_phone_params" {
  description = "Roster SSM SecureString parameter names (created by scripts/seed-roster; the owner sets the numbers)."
  value       = local.roster_phone_params
}

# --- M4 The Operator ---

output "operator_flow_ack_function_name" {
  description = "operator-flow-ack (Flow_Lambda, key 1) Lambda name."
  value       = aws_lambda_function.fn["operator-flow-ack"].function_name
}

output "operator_flow_ack_log_group_name" {
  description = "operator-flow-ack log group (flow_ack_result, flow_ack_failed lines)."
  value       = aws_cloudwatch_log_group.fn["operator-flow-ack"].name
}

output "operator_flow_id" {
  description = "Operator contact flow id (not secret; code reads it from SSM)."
  value       = aws_connect_contact_flow.operator.contact_flow_id
}

output "ssm_prefix" {
  description = "Common start of the Sirenus SSM parameter names (notify-call SSM_PREFIX)."
  value       = local.ssm_prefix
}

output "source_number_param" {
  description = "Connect source number SSM SecureString name (created by scripts/seed-roster; the owner sets the number)."
  value       = local.source_number_param
}

output "call_start_failed_alarm_name" {
  description = "CloudWatch alarm on notify-call call_start_failed lines (not a page alarm)."
  value       = aws_cloudwatch_metric_alarm.call_start_failed.alarm_name
}

output "call_mode" {
  description = "notify-call CALL_MODE (stub or real)."
  value       = var.call_mode
}

# Handoff file for Kiro and scripts/golden-path. Non-sensitive values only.
resource "local_file" "outputs" {
  filename        = "${path.module}/../outputs/core.json"
  file_permission = "0644"
  content = "${jsonencode({
    region                    = var.region
    env                       = var.env
    api_id                    = aws_apigatewayv2_api.core.id
    ingest_url                = "${aws_apigatewayv2_stage.default.invoke_url}${local.ingest_path}"
    ingest_route              = local.ingest_route_key
    adapter_function_name     = aws_lambda_function.fn["cloudwatch-adapter"].function_name
    ingest_function_name      = aws_lambda_function.fn["ingest"].function_name
    adapter_log_group_name    = aws_cloudwatch_log_group.fn["cloudwatch-adapter"].name
    ingest_log_group_name     = aws_cloudwatch_log_group.fn["ingest"].name
    adapter_failure_queue_url = aws_sqs_queue.adapter_failures.url
    page_alarm_rule_name      = aws_cloudwatch_event_rule.page_alarms.name
    page_alarm_prefix         = var.page_alarm_prefix

    # M3 Escalation
    ack_url                        = "${aws_apigatewayv2_stage.default.invoke_url}${local.ack_path}"
    ack_route                      = local.ack_route_key
    table_name                     = aws_dynamodb_table.main.name
    table_arn                      = aws_dynamodb_table.main.arn
    state_machine_arn              = aws_sfn_state_machine.escalation.arn
    state_machine_name             = aws_sfn_state_machine.escalation.name
    state_machine_log_group_name   = aws_cloudwatch_log_group.sfn.name
    ack_api_function_name          = aws_lambda_function.fn["ack-api"].function_name
    notify_light_function_name     = aws_lambda_function.fn["notify-light"].function_name
    notify_call_function_name      = aws_lambda_function.fn["notify-call"].function_name
    mark_wait_ended_function_name  = aws_lambda_function.fn["mark-wait-ended"].function_name
    ack_api_log_group_name         = aws_cloudwatch_log_group.fn["ack-api"].name
    notify_light_log_group_name    = aws_cloudwatch_log_group.fn["notify-light"].name
    notify_call_log_group_name     = aws_cloudwatch_log_group.fn["notify-call"].name
    mark_wait_ended_log_group_name = aws_cloudwatch_log_group.fn["mark-wait-ended"].name
    roster_phone_params            = local.roster_phone_params
    tier1_wait_seconds             = var.tier1_wait_seconds
    tier2_wait_seconds             = var.tier2_wait_seconds

    # M4 The Operator (no Connect instance id or alias: code reads the id from SSM)
    call_mode                        = var.call_mode
    operator_flow_ack_function_name  = aws_lambda_function.fn["operator-flow-ack"].function_name
    operator_flow_ack_log_group_name = aws_cloudwatch_log_group.fn["operator-flow-ack"].name
    operator_flow_id                 = aws_connect_contact_flow.operator.contact_flow_id
    ssm_prefix                       = local.ssm_prefix
    source_number_param              = local.source_number_param
    call_start_failed_alarm_name     = aws_cloudwatch_metric_alarm.call_start_failed.alarm_name
  })}\n"
}
