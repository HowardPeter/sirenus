# --- Drill state machine -------------------------------------------------------
# Kiro's ASL (demo-harness/drill/state-machine.asl.json). Only placeholder: drill_worker_arn.
# One run lasts at most ~25 min (120 s warm-up + 15 min fault + 10 min recovery cap).

resource "aws_sfn_state_machine" "drill" {
  #checkov:skip=CKV_AWS_284:X-Ray is not used; runs are traced through the drill table and worker logs.
  #checkov:skip=CKV_AWS_285:Logging is on, at ERROR without execution data.
  name     = local.state_machine_name
  type     = "STANDARD"
  role_arn = aws_iam_role.sfn.arn

  definition = fileexists(var.asl_file) ? templatefile(var.asl_file, {
    drill_worker_arn = aws_lambda_function.fn["drill-worker"].arn
  }) : "{}"

  logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.drill["drill-sfn"].arn}:*"
    level                  = "ERROR"
    include_execution_data = false
  }

  tracing_configuration {
    enabled = false
  }

  tags = merge(var.tags, { Name = local.state_machine_name })

  lifecycle {
    precondition {
      condition     = fileexists(var.asl_file)
      error_message = "demo-harness/drill/state-machine.asl.json is missing (Kiro's M8 code)."
    }
    postcondition {
      condition     = self.arn == local.state_machine_arn
      error_message = "State machine ARN differs from local.state_machine_arn, which drill-api's env and role use."
    }
  }

  depends_on = [aws_iam_role_policy.sfn]
}
