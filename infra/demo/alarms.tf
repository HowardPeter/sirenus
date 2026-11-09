# CloudWatch alarms on POST /checkout only. GET /catalog is the control route and has none.
# Needs detailed_metrics_enabled on the stage (api.tf) for the Method/Resource dimensions.

locals {
  checkout_dims = {
    ApiId    = aws_apigatewayv2_api.shop.id
    Stage    = aws_apigatewayv2_stage.default.name
    Method   = "POST"
    Resource = "/checkout"
  }

  alarm_actions = var.alarm_sns_topic_arn == null ? [] : [var.alarm_sns_topic_arn]
}

resource "aws_cloudwatch_metric_alarm" "checkout_5xx_rate" {
  alarm_name        = "${local.name_prefix}-checkout-5xx-rate"
  alarm_description = "POST /checkout 5xx rate >= ${var.checkout_5xx_rate_threshold_pct}% (only when >= ${var.checkout_5xx_min_requests} requests in the period). Baseline 0%."

  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.checkout_5xx_rate_threshold_pct
  evaluation_periods  = var.alarm_evaluation_periods
  datapoints_to_alarm = var.alarm_datapoints_to_alarm
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions

  metric_query {
    id = "m5xx"
    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "5xx"
      dimensions  = local.checkout_dims
      period      = var.alarm_period_seconds
      stat        = "Sum"
    }
  }

  metric_query {
    id = "mcount"
    metric {
      namespace   = "AWS/ApiGateway"
      metric_name = "Count"
      dimensions  = local.checkout_dims
      period      = var.alarm_period_seconds
      stat        = "Sum"
    }
  }

  metric_query {
    id          = "rate"
    label       = "POST /checkout 5xx rate (%)"
    expression  = "IF(mcount >= ${var.checkout_5xx_min_requests}, 100 * FILL(m5xx, 0) / mcount, 0)"
    return_data = true
  }

  tags = { Name = "${local.name_prefix}-checkout-5xx-rate" }
}

resource "aws_cloudwatch_metric_alarm" "checkout_latency_p95" {
  alarm_name        = "${local.name_prefix}-checkout-latency-p95"
  alarm_description = "POST /checkout p95 latency >= ${var.checkout_latency_p95_threshold_ms} ms. Warm baseline p50 26 ms, p99 145 ms."

  namespace          = "AWS/ApiGateway"
  metric_name        = "Latency"
  dimensions         = local.checkout_dims
  period             = var.alarm_period_seconds
  extended_statistic = "p95"

  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.checkout_latency_p95_threshold_ms
  evaluation_periods  = var.alarm_evaluation_periods
  datapoints_to_alarm = var.alarm_datapoints_to_alarm
  treat_missing_data  = "notBreaching"

  alarm_actions = local.alarm_actions
  ok_actions    = local.alarm_actions

  tags = { Name = "${local.name_prefix}-checkout-latency-p95" }
}
