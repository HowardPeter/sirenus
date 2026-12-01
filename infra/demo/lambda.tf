# demo-harness target app: catalog + checkout Lambdas.
# Build first (outside Terraform): cd demo-harness && npm ci && npm run build

# --- Code --------------------------------------------------------------------

data "archive_file" "fn" {
  for_each = local.functions

  type        = "zip"
  source_file = "${local.dist_dir}/${each.key}.mjs"
  output_path = "${path.module}/.build/${each.key}.zip"

  lifecycle {
    precondition {
      condition     = fileexists("${local.dist_dir}/${each.key}.mjs")
      error_message = "demo-harness/dist/${each.key}.mjs is missing. Build first: cd demo-harness && npm ci && npm run build"
    }
  }
}

# --- Functions -----------------------------------------------------------------

resource "aws_lambda_function" "fn" {
  #checkov:skip=CKV_AWS_117:Supabase is reached over the public internet; a VPC would add a NAT for nothing.
  #checkov:skip=CKV_AWS_116:Invoked synchronously by API Gateway; a DLQ never receives anything.
  #checkov:skip=CKV_AWS_272:Code signing is out of scope for the demo app.
  #checkov:skip=CKV_AWS_173:Env vars use the AWS-managed key; a CMK adds cost and KMS permissions.
  #checkov:skip=CKV_AWS_50:X-Ray would need permissions beyond logs + the fault flag.
  for_each = local.functions

  function_name                  = "${local.name_prefix}-${each.key}"
  description                    = "demo-harness ${each.key} (Nightmare Drill target app)."
  role                           = aws_iam_role.fn[each.key].arn
  runtime                        = "nodejs22.x"
  handler                        = "${each.key}.handler"
  architectures                  = ["arm64"]
  filename                       = data.archive_file.fn[each.key].output_path
  source_code_hash               = data.archive_file.fn[each.key].output_base64sha256
  timeout                        = 5
  memory_size                    = var.lambda_memory_mb
  reserved_concurrent_executions = each.value.reserved_concurrency
  layers                         = each.value.layers

  environment {
    variables = each.value.env
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.fn[each.key].name
  }

  tags = { Name = "${local.name_prefix}-${each.key}" }

  depends_on = [aws_iam_role_policy.fn, aws_iam_role_policy.checkout_fis]
}

# --- LOAD GENERATOR ------------------------------------------------------------
# demo-harness Load_Generator: steady HTTP traffic to the target app so the M2 alarms have data.
# Invoked once a minute by the EventBridge schedule in event_bridge.tf (off unless loadgen_enabled).
# Built by the same `npm run build` as the other two functions.

data "archive_file" "loadgen" {
  type        = "zip"
  source_file = "${local.dist_dir}/loadgen.mjs"
  output_path = "${path.module}/.build/loadgen.zip"

  lifecycle {
    precondition {
      condition     = fileexists("${local.dist_dir}/loadgen.mjs")
      error_message = "demo-harness/dist/loadgen.mjs is missing. Build first: cd demo-harness && npm ci && npm run build"
    }
  }
}

resource "aws_lambda_function" "loadgen" {
  #checkov:skip=CKV_AWS_117:Calls the public API Gateway URL only; a VPC would add a NAT for nothing.
  #checkov:skip=CKV_AWS_116:A failed run has nothing worth replaying; its Run_Summary log line is the record.
  #checkov:skip=CKV_AWS_272:Code signing is out of scope for the demo app.
  #checkov:skip=CKV_AWS_173:Env vars hold no secrets; AWS-managed key is enough.
  #checkov:skip=CKV_AWS_50:X-Ray would need permissions beyond logs.
  function_name                  = "${local.name_prefix}-loadgen"
  description                    = "demo-harness load generator (steady traffic for M2 tests and drills)."
  role                           = aws_iam_role.loadgen.arn
  runtime                        = "nodejs22.x"
  handler                        = "loadgen.handler"
  architectures                  = ["arm64"]
  filename                       = data.archive_file.loadgen.output_path
  source_code_hash               = data.archive_file.loadgen.output_base64sha256
  timeout                        = 60 # Run window 50 s, returns before 55 s; headroom so the summary is logged.
  memory_size                    = 128
  reserved_concurrent_executions = var.loadgen_reserved_concurrency

  environment {
    variables = {
      BASE_URL         = aws_apigatewayv2_stage.default.invoke_url
      CHECKOUT_PER_MIN = tostring(var.loadgen_checkout_per_min)
      CATALOG_PER_MIN  = tostring(var.loadgen_catalog_per_min)
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.loadgen.name
  }

  tags = { Name = "${local.name_prefix}-loadgen" }

  depends_on = [aws_iam_role_policy.loadgen]
}
