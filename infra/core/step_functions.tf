# --- Escalation state machine (M3) ---------------------------------------------
# Definition is Kiro's ASL (services/state-machine/escalation.asl.json). Waits come from the
# execution input (tier1WaitSeconds, tier2WaitSeconds) that ingest sends, not from the definition.
# Execution name = incident id (set by ingest).

resource "aws_sfn_state_machine" "escalation" {
  #checkov:skip=CKV_AWS_284:X-Ray is not used; the golden-path script times via timeline items and log lines.
  #checkov:skip=CKV_AWS_285:Logging is on, at ERROR without execution data, so the task token is never logged.
  name     = local.state_machine_name
  type     = "STANDARD"
  role_arn = aws_iam_role.sfn.arn

  definition = fileexists(local.asl_path) ? templatefile(local.asl_path, {
    NotifyLightFunctionArn   = aws_lambda_function.fn["notify-light"].arn
    NotifyCallFunctionArn    = aws_lambda_function.fn["notify-call"].arn
    MarkWaitEndedFunctionArn = aws_lambda_function.fn["mark-wait-ended"].arn
  }) : "{}"

  logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.sfn.arn}:*"
    level                  = "ERROR"
    include_execution_data = false # Execution data holds the task token.
  }

  tracing_configuration {
    enabled = false
  }

  tags = { Name = local.state_machine_name }

  lifecycle {
    precondition {
      condition     = fileexists(local.asl_path)
      error_message = "services/state-machine/escalation.asl.json is missing (Kiro's M3 code). Pull it before planning."
    }
    postcondition {
      condition     = self.arn == local.state_machine_arn
      error_message = "State machine ARN differs from local.state_machine_arn, which ingest's env and IAM use."
    }
  }

  depends_on = [aws_iam_role_policy.sfn]
}
