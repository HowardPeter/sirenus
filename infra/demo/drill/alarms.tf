# --- Safety alarm --------------------------------------------------------------
# The core's own Lambdas (ingest, engine, notify, ack) share the account's concurrency. A drill must
# never starve the system that is paging: this alarm is the FIS stop condition and a worker end check.
# Not part of the page alarm (name has no sirenus-page- prefix) and carries no sirenus: tags.

resource "aws_cloudwatch_metric_alarm" "safety" {
  alarm_name        = "${var.name_prefix}-drill-safety"
  alarm_description = "Nightmare Drill safety stop: account Lambda ConcurrentExecutions max >= ${var.drill_safety_concurrency}. Stops the FIS experiment and ends the drill. Not paged."

  namespace           = "AWS/Lambda"
  metric_name         = "ConcurrentExecutions" # No dimension: account level.
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  datapoints_to_alarm = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  threshold           = var.drill_safety_concurrency
  treat_missing_data  = "notBreaching"

  tags = merge(var.tags, { Name = "${var.name_prefix}-drill-safety" })
}
