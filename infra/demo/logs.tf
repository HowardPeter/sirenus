# --- Logs ----------------------------------------------------------------------

resource "aws_cloudwatch_log_group" "fn" {
  #checkov:skip=CKV_AWS_158:Demo app logs hold no secrets; AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps demo cost down.
  for_each = local.functions

  name              = "/aws/lambda/${local.name_prefix}-${each.key}"
  retention_in_days = var.log_retention_days

  tags = { Name = "${local.name_prefix}-${each.key}" }
}
