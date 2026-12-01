output "base_url" {
  description = "Target app base URL. Routes: GET /catalog, POST /checkout."
  value       = aws_apigatewayv2_stage.default.invoke_url
}

output "catalog_function_name" {
  description = "Catalog Lambda name."
  value       = aws_lambda_function.fn["catalog"].function_name
}

output "checkout_function_name" {
  description = "Checkout Lambda name."
  value       = aws_lambda_function.fn["checkout"].function_name
}

output "fault_flag_param_name" {
  description = "SSM parameter the checkout Lambda reads as its fault switch."
  value       = aws_ssm_parameter.checkout_fault_flag.name
}

output "api_id" {
  description = "HTTP API id (the ApiId dimension for M2's 5xx and Latency alarms)."
  value       = aws_apigatewayv2_api.shop.id
}

output "checkout_5xx_alarm_name" {
  description = "POST /checkout 5xx-rate alarm name (display only, not paged)."
  value       = aws_cloudwatch_metric_alarm.checkout_5xx_rate.alarm_name
}

output "checkout_5xx_alarm_arn" {
  description = "POST /checkout 5xx-rate alarm ARN (display only, not paged)."
  value       = aws_cloudwatch_metric_alarm.checkout_5xx_rate.arn
}

output "checkout_latency_alarm_name" {
  description = "POST /checkout p99-latency alarm name (child of the page alarm)."
  value       = aws_cloudwatch_metric_alarm.checkout_latency_p99.alarm_name
}

output "checkout_latency_alarm_arn" {
  description = "POST /checkout p99-latency alarm ARN (child of the page alarm)."
  value       = aws_cloudwatch_metric_alarm.checkout_latency_p99.arn
}

output "checkout_burn_short_alarm_name" {
  description = "POST /checkout short-window burn-rate alarm name (child of the page alarm)."
  value       = aws_cloudwatch_metric_alarm.checkout_burn["short"].alarm_name
}

output "checkout_burn_short_alarm_arn" {
  description = "POST /checkout short-window burn-rate alarm ARN (child of the page alarm)."
  value       = aws_cloudwatch_metric_alarm.checkout_burn["short"].arn
}

output "checkout_burn_long_alarm_name" {
  description = "POST /checkout long-window burn-rate alarm name (child of the page alarm)."
  value       = aws_cloudwatch_metric_alarm.checkout_burn["long"].alarm_name
}

output "checkout_burn_long_alarm_arn" {
  description = "POST /checkout long-window burn-rate alarm ARN (child of the page alarm)."
  value       = aws_cloudwatch_metric_alarm.checkout_burn["long"].arn
}

output "page_alarms" {
  description = "Composite page alarms by key (errors, latency): name (sirenus-page- prefix, matched by the core's EventBridge rule) and ARN (the incident dedupKey / source.ref). Keys match the scenario pageAlarm field."
  value       = local.page_alarm_outputs
}

output "fault_latency_ms_max" {
  description = "Upper bound for latencyMs in the fault flag (keeps checkout under its 5 s timeout)."
  value       = local.fault_latency_ms_max
}

output "loadgen_function_name" {
  description = "Load generator Lambda name."
  value       = aws_lambda_function.loadgen.function_name
}

output "loadgen_function_arn" {
  description = "Load generator Lambda ARN (the Scheduler target)."
  value       = aws_lambda_function.loadgen.arn
}

output "loadgen_schedule_name" {
  description = "EventBridge Scheduler schedule (group default) that drives the load generator. Drills enable/disable it by name."
  value       = aws_scheduler_schedule.loadgen.name
}

# --- M8 Nightmare Drill (null when drill_enabled = false) ---------------------------

output "drill_api_url" {
  description = "Drill HTTP API base URL (JWT /v0/web/drills..., IAM /v0/drills...)."
  value       = try(module.drill[0].drill_api_url, null)
}

output "drill_table_name" {
  description = "Drill table (runs, lock, day counters)."
  value       = try(module.drill[0].drill_table_name, null)
}

output "drill_state_machine_arn" {
  description = "Drill state machine ARN."
  value       = try(module.drill[0].drill_state_machine_arn, null)
}

output "drill_safety_alarm_name" {
  description = "Safety alarm (account Lambda concurrency); FIS stop condition and drill end check."
  value       = try(module.drill[0].drill_safety_alarm_name, null)
}

output "fis_config_bucket" {
  description = "Bucket the FIS Lambda extension on checkout polls (FisConfigs/)."
  value       = try(module.drill[0].fis_config_bucket, null)
}

output "fis_template_ids" {
  description = "Scenario id -> FIS experiment template id (fis scenarios only)."
  value       = try(module.drill[0].fis_template_ids, null)
}

output "drill_log_group_names" {
  description = "Drill log groups (drill-api, drill-worker, operator-audio, drill-sfn, drill-api-access, fis)."
  value       = try(module.drill[0].drill_log_group_names, null)
}

output "drill_function_names" {
  description = "drill-api, drill-worker and operator-audio Lambda names."
  value       = try(module.drill[0].drill_function_names, null)
}

output "operator_audio_function_name" {
  description = "Virtual phone audio Lambda (spec virtual-phone); null when the drill is off."
  value       = try(module.drill[0].operator_audio_function_name, null)
}

output "operator_audio_log_group_name" {
  description = "Log group of the virtual phone audio Lambda; null when the drill is off."
  value       = try(module.drill[0].operator_audio_log_group_name, null)
}

output "operator_audio_url" {
  description = "Virtual phone audio route base URL (also operatorAudioUrl in /drill.json); null when the drill is off."
  value       = try(module.drill[0].operator_audio_url, null)
}

# Handoff file for Kiro and scripts. Non-sensitive values only: no DB URL or host.
# Alarm ARNs are included (they carry the account ID, which is not a secret; the page alarm ARN is the dedupKey).
resource "local_file" "outputs" {
  filename        = "${path.module}/../outputs/demo.json"
  file_permission = "0644"
  content = "${jsonencode({
    region                         = var.region
    base_url                       = aws_apigatewayv2_stage.default.invoke_url
    api_id                         = aws_apigatewayv2_api.shop.id
    stage                          = aws_apigatewayv2_stage.default.name
    routes                         = values(local.routes)
    catalog_function_name          = aws_lambda_function.fn["catalog"].function_name
    checkout_function_name         = aws_lambda_function.fn["checkout"].function_name
    fault_flag_param_name          = aws_ssm_parameter.checkout_fault_flag.name
    fault_latency_ms_max           = local.fault_latency_ms_max
    checkout_5xx_alarm_name        = aws_cloudwatch_metric_alarm.checkout_5xx_rate.alarm_name
    checkout_5xx_alarm_arn         = aws_cloudwatch_metric_alarm.checkout_5xx_rate.arn
    checkout_latency_alarm_name    = aws_cloudwatch_metric_alarm.checkout_latency_p99.alarm_name
    checkout_latency_alarm_arn     = aws_cloudwatch_metric_alarm.checkout_latency_p99.arn
    checkout_burn_short_alarm_name = aws_cloudwatch_metric_alarm.checkout_burn["short"].alarm_name
    checkout_burn_short_alarm_arn  = aws_cloudwatch_metric_alarm.checkout_burn["short"].arn
    checkout_burn_long_alarm_name  = aws_cloudwatch_metric_alarm.checkout_burn["long"].alarm_name
    checkout_burn_long_alarm_arn   = aws_cloudwatch_metric_alarm.checkout_burn["long"].arn
    page_alarms                    = local.page_alarm_outputs
    loadgen_function_name          = aws_lambda_function.loadgen.function_name
    loadgen_schedule_name          = aws_scheduler_schedule.loadgen.name
    loadgen_schedule_group         = aws_scheduler_schedule.loadgen.group_name
    drill_api_url                  = try(module.drill[0].drill_api_url, null)
    drill_table_name               = try(module.drill[0].drill_table_name, null)
    drill_state_machine_arn        = try(module.drill[0].drill_state_machine_arn, null)
    drill_safety_alarm_name        = try(module.drill[0].drill_safety_alarm_name, null)
    fis_config_bucket              = try(module.drill[0].fis_config_bucket, null)
    fis_template_ids               = try(module.drill[0].fis_template_ids, null)
    drill_log_group_names          = try(module.drill[0].drill_log_group_names, null)
    drill_function_names           = try(module.drill[0].drill_function_names, null)
    operator_audio_function_name   = try(module.drill[0].operator_audio_function_name, null)
    operator_audio_log_group_name  = try(module.drill[0].operator_audio_log_group_name, null)
    operator_audio_url             = try(module.drill[0].operator_audio_url, null)
  })}\n"
}
