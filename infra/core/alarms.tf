# --- M4 The Operator: call_start_failed alarm ----------------------------------------
# A failed real call start is only a log line (the wait stays live and the timeout decides), so it
# gets a metric and an alarm to stay visible. Not paged through Sirenus: the name must not match
# var.page_alarm_prefix, or the M2 adapter would page about the broken call path itself.

resource "aws_cloudwatch_log_metric_filter" "call_start_failed" {
  name           = "${local.name_prefix}-call-start-failed"
  log_group_name = aws_cloudwatch_log_group.fn["notify-call"].name

  # Quoted term, not a { $.msg = ... } selector: with log_format = "Text" each line has a
  # timestamp/requestId/level prefix before the JSON. The string occurs only as that msg value.
  pattern = "\"call_start_failed\""

  metric_transformation {
    name          = "CallStartFailed"
    namespace     = "Sirenus/${local.name_prefix}"
    value         = "1"
    default_value = "0"
    unit          = "Count"
  }
}

resource "aws_sns_topic" "alarms" {
  #checkov:skip=CKV_AWS_26:CloudWatch alarms cannot publish to a topic under the AWS managed aws/sns key; a CMK for one email alarm is overkill. Messages hold only alarm metadata.
  count = var.alarm_email == null ? 0 : 1

  name = "${local.name_prefix}-ops-alarms"

  tags = { Name = "${local.name_prefix}-ops-alarms" }
}

resource "aws_sns_topic_subscription" "alarm_email" {
  count = var.alarm_email == null ? 0 : 1

  topic_arn = aws_sns_topic.alarms[0].arn
  protocol  = "email"
  endpoint  = var.alarm_email # The owner confirms the subscription email once.
}

resource "aws_cloudwatch_metric_alarm" "call_start_failed" {
  alarm_name        = local.call_start_failed_alarm_name
  alarm_description = "Sirenus Operator: notify-call logged call_start_failed (SSM or Connect failure, or deadline). The tier wait still escalates by timeout."

  namespace           = aws_cloudwatch_log_metric_filter.call_start_failed.metric_transformation[0].namespace
  metric_name         = aws_cloudwatch_log_metric_filter.call_start_failed.metric_transformation[0].name
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  alarm_actions = aws_sns_topic.alarms[*].arn
  ok_actions    = aws_sns_topic.alarms[*].arn

  tags = { Name = local.call_start_failed_alarm_name }

  lifecycle {
    precondition {
      condition     = !startswith(local.call_start_failed_alarm_name, var.page_alarm_prefix)
      error_message = "The call_start_failed alarm name must not start with page_alarm_prefix, or Sirenus would page about its own call path."
    }
  }
}

# --- M6 Beacon: lost light publish ------------------------------------------------------
# A failed publish is only a log line, and resolve is the last publisher of an incident: if it
# fails, the retained message stays red after the close. Patterns are quoted terms (log_format
# "Text", same reason as above). Skip reasons incident_not_found and no_light_level are expected
# (removed or pre-M6 incidents) and are not counted; invalid_message is a core bug and is.

locals {
  light_failure_patterns = {
    publish_failed       = "\"light_publish_failed\""
    read_failed          = "\"light_read_failed\""
    config_missing       = "\"light_config_missing\""
    skip_deadline        = "\"light_publish_skipped\" \"deadline\""
    skip_bound_reached   = "\"light_publish_skipped\" \"bound_reached\""
    skip_invalid_message = "\"light_publish_skipped\" \"invalid_message\""
  }

  light_failure_filters = {
    for pair in setproduct(local.light_publishers, keys(local.light_failure_patterns)) :
    "${pair[0]}.${pair[1]}" => { fn = pair[0], pattern = local.light_failure_patterns[pair[1]] }
  }
}

resource "aws_cloudwatch_log_metric_filter" "light_publish_failed" {
  for_each = local.light_failure_filters

  name           = "${local.name_prefix}-light-${replace(each.key, ".", "-")}"
  log_group_name = aws_cloudwatch_log_group.fn[each.value.fn].name
  pattern        = each.value.pattern

  # All filters feed one metric, so one alarm covers both functions and every failure kind.
  metric_transformation {
    name          = "LightPublishFailed"
    namespace     = "Sirenus/${local.name_prefix}"
    value         = "1"
    default_value = "0"
    unit          = "Count"
  }
}

resource "aws_cloudwatch_metric_alarm" "light_publish_failed" {
  alarm_name        = local.light_publish_failed_alarm_name
  alarm_description = "Sirenus Beacon: notify-light or ingest could not publish the light state (publish/read failure, missing config, deadline, bound reached or invalid message). The retained state on sirenus/signal may be stale."

  namespace           = "Sirenus/${local.name_prefix}"
  metric_name         = "LightPublishFailed"
  statistic           = "Sum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 1
  comparison_operator = "GreaterThanOrEqualToThreshold"
  treat_missing_data  = "notBreaching"

  alarm_actions = aws_sns_topic.alarms[*].arn
  ok_actions    = aws_sns_topic.alarms[*].arn

  tags = { Name = local.light_publish_failed_alarm_name }

  depends_on = [aws_cloudwatch_log_metric_filter.light_publish_failed]

  lifecycle {
    precondition {
      condition     = !startswith(local.light_publish_failed_alarm_name, var.page_alarm_prefix)
      error_message = "The light_publish_failed alarm name must not start with page_alarm_prefix, or Sirenus would page about its own light path."
    }
  }
}
