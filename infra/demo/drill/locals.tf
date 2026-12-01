data "aws_caller_identity" "current" {}
data "aws_region" "current" {}
data "aws_partition" "current" {}

locals {
  account_id = data.aws_caller_identity.current.account_id
  region     = data.aws_region.current.region
  partition  = data.aws_partition.current.partition

  # Log groups live under /sirenus/demo/, never /aws/lambda/sirenus-demo-: that prefix is the page
  # alarm's sirenus:logs tag, and drill logs must stay out of the Incident screen's error logs.
  log_prefix = "/${var.project_name}/${var.env}"

  functions = {
    "drill-api" = {
      description = "Nightmare Drill API: scenarios, intro audio, start, end fault, run list."
      memory_mb   = 256 # DynamoDB + one Polly call for the intro.
      timeout     = 15
    }
    "drill-worker" = {
      description = "Nightmare Drill worker: one step per call (begin, tick, cleanup)."
      memory_mb   = 128 # One AWS call per step.
      timeout     = 30
    }
    # Virtual phone (spec virtual-phone, docs/briefs/p5-virtual-phone-infra.md): the Operator's
    # script as MP3 for the judge's phone window. Separate from drill-api because it reads the core
    # incidents table, and drill-api must not.
    "operator-audio" = {
      description = "Virtual phone: Polly MP3 of The Operator's script for an incident's current call."
      memory_mb   = 256 # One DynamoDB read and one Polly call; MP3 cached in memory.
      timeout     = 10
    }
  }

  # Scenario files: one fact, one place. The FIS templates read the actions from the files themselves.
  scenarios = {
    for f in fileset(var.scenarios_dir, "*.json") :
    trimsuffix(f, ".json") => jsondecode(file("${var.scenarios_dir}/${f}"))
  }
  fis_scenarios = { for id, s in local.scenarios : id => s if try(s.fault.kind, "") == "fis" }

  voice_param_name = "${var.core.ssm_prefix}/operator/voice"
  voice_param_arn  = "arn:${local.partition}:ssm:${local.region}:${local.account_id}:parameter${local.voice_param_name}"

  cognito_issuer = "https://cognito-idp.${var.core.region}.amazonaws.com/${var.core.user_pool_id}"
}

locals {
  # Built from the name so drill-api's env and role do not depend on the machine, which depends on
  # drill-worker (both functions share one depends_on). Checked by a postcondition in step_functions.tf.
  state_machine_name = "${var.name_prefix}-drill"
  state_machine_arn  = "arn:${local.partition}:states:${local.region}:${local.account_id}:stateMachine:${local.state_machine_name}"
}
