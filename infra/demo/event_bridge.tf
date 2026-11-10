# --- LOAD GENERATOR ------------------------------------------------------------
# EventBridge Scheduler: invokes the load generator (lambda.tf) once a minute while loadgen_enabled = true.
# Role and permissions: aws_iam_role.loadgen_scheduler in iam.tf.

# Drills may toggle State with the CLI; the next apply resets it to var.loadgen_enabled (off by default).
resource "aws_scheduler_schedule" "loadgen" {
  name                = "${local.name_prefix}-loadgen"
  group_name          = "default"
  description         = "Invokes the demo load generator once a minute. Enabled only for M2 tests and drills."
  schedule_expression = "rate(1 minute)"
  state               = var.loadgen_enabled ? "ENABLED" : "DISABLED"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.loadgen.arn
    role_arn = aws_iam_role.loadgen_scheduler.arn

    # No retries and a 60 s max age: a missed minute is dropped, so runs never pile up or overlap.
    retry_policy {
      maximum_retry_attempts       = 0
      maximum_event_age_in_seconds = 60
    }
  }

  depends_on = [aws_iam_role_policy.loadgen_scheduler]
}
