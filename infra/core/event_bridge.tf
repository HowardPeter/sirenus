# --- Alarm state changes -> adapter ---------------------------------------------
# Matches every state change (ALARM, OK, INSUFFICIENT_DATA) of alarms whose name starts
# with var.page_alarm_prefix, metric or composite. The adapter decides what to do with each.
# Must live in the same region as the alarms.

resource "aws_cloudwatch_event_rule" "page_alarms" {
  name        = "${local.name_prefix}-page-alarm-state-change"
  description = "CloudWatch alarm state changes for ${var.page_alarm_prefix}* alarms -> cloudwatch-adapter."

  event_pattern = jsonencode({
    source      = ["aws.cloudwatch"]
    detail-type = ["CloudWatch Alarm State Change"]
    detail = {
      alarmName = [{ prefix = var.page_alarm_prefix }]
    }
  })

  tags = { Name = "${local.name_prefix}-page-alarm-state-change" }
}

resource "aws_cloudwatch_event_target" "adapter" {
  rule      = aws_cloudwatch_event_rule.page_alarms.name
  target_id = "cloudwatch-adapter"
  arn       = aws_lambda_function.fn["cloudwatch-adapter"].arn
}

resource "aws_lambda_permission" "events_adapter" {
  statement_id  = "AllowPageAlarmRuleInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn["cloudwatch-adapter"].function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.page_alarms.arn
}
