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

  environment {
    variables = each.value.env
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.fn[each.key].name
  }

  tags = { Name = "${local.name_prefix}-${each.key}" }

  depends_on = [aws_iam_role_policy.fn]
}
