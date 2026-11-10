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

output "page_alarm_name" {
  description = "Composite page alarm name (sirenus-page- prefix, matched by the core's EventBridge rule)."
  value       = aws_cloudwatch_composite_alarm.checkout_page.alarm_name
}

output "page_alarm_arn" {
  description = "Composite page alarm ARN (the incident dedupKey / source.ref)."
  value       = aws_cloudwatch_composite_alarm.checkout_page.arn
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
    page_alarm_name                = aws_cloudwatch_composite_alarm.checkout_page.alarm_name
    page_alarm_arn                 = aws_cloudwatch_composite_alarm.checkout_page.arn
    loadgen_function_name          = aws_lambda_function.loadgen.function_name
    loadgen_schedule_name          = aws_scheduler_schedule.loadgen.name
  })}\n"
}
