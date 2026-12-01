output "checkout_fis" {
  description = "What the root adds to the checkout Lambda: FIS extension layer, env vars, S3 read policy."
  value = {
    layer_arn           = data.aws_ssm_parameter.fis_extension_layer.insecure_value
    env                 = local.checkout_fis_env
    s3_read_policy_json = data.aws_iam_policy_document.checkout_fis_read.json
  }
}

output "drill_api_url" {
  description = "Drill HTTP API base URL (no trailing slash)."
  value       = trimsuffix(aws_apigatewayv2_stage.drill.invoke_url, "/")
}

output "drill_table_name" {
  description = "Drill table (runs, lock, day counters)."
  value       = aws_dynamodb_table.drill.name
}

output "drill_state_machine_arn" {
  description = "Drill state machine ARN."
  value       = aws_sfn_state_machine.drill.arn
}

output "drill_safety_alarm_name" {
  description = "Safety alarm (account Lambda concurrency); FIS stop condition."
  value       = aws_cloudwatch_metric_alarm.safety.alarm_name
}

output "fis_config_bucket" {
  description = "Bucket the FIS Lambda extension polls (FisConfigs/)."
  value       = aws_s3_bucket.fis_config.bucket
}

output "fis_template_ids" {
  description = "Scenario id -> FIS experiment template id (fis scenarios only)."
  value       = local.fis_template_ids
}

output "drill_log_group_names" {
  description = "Drill log groups by key (drill-api, drill-worker, operator-audio, drill-sfn, drill-api-access, fis)."
  value       = { for k, g in aws_cloudwatch_log_group.drill : k => g.name }
}

output "drill_function_names" {
  description = "drill-api, drill-worker and operator-audio Lambda names."
  value       = { for k, f in aws_lambda_function.fn : k => f.function_name }
}

output "operator_audio_function_name" {
  description = "Virtual phone audio Lambda (spec virtual-phone)."
  value       = aws_lambda_function.fn["operator-audio"].function_name
}

output "operator_audio_log_group_name" {
  description = "Log group of the virtual phone audio Lambda."
  value       = aws_cloudwatch_log_group.drill["operator-audio"].name
}

output "operator_audio_url" {
  description = "Base URL of the virtual phone audio route (the web appends /{incidentId}/{tier})."
  value       = "${trimsuffix(aws_apigatewayv2_stage.drill.invoke_url, "/")}/v0/web/operator-audio"
}
