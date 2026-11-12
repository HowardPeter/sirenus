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
  })}\n"
}
