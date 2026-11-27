# --- Logs ----------------------------------------------------------------------
# One group per Lambda: scripts/golden-path counts incident_event_sent (adapter)
# and incident_event_received (ingest) here.

resource "aws_cloudwatch_log_group" "fn" {
  #checkov:skip=CKV_AWS_158:Logs hold no secrets or contact data (contract forbids it); AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps cost down.
  for_each = local.functions

  name              = "/aws/lambda/${local.name_prefix}-${each.key}"
  retention_in_days = var.log_retention_days

  tags = { Name = "${local.name_prefix}-${each.key}" }
}

resource "aws_cloudwatch_log_group" "api_access" {
  #checkov:skip=CKV_AWS_158:Access logs hold no secrets; AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps cost down.
  name              = "/aws/apigateway/${local.name_prefix}-core"
  retention_in_days = var.log_retention_days

  tags = { Name = "${local.name_prefix}-core-access" }
}

resource "aws_cloudwatch_log_group" "sfn" {
  #checkov:skip=CKV_AWS_158:ERROR level without execution data; no secrets or contact data. AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps cost down.
  name              = "/aws/vendedlogs/states/${local.state_machine_name}"
  retention_in_days = var.log_retention_days

  tags = { Name = local.state_machine_name }
}

# --- M7 Control room: WebSocket access logs ------------------------------------

resource "aws_cloudwatch_log_group" "ws_access" {
  #checkov:skip=CKV_AWS_158:Fixed field list without the query string token (api_gateway.tf); AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps cost down.
  name              = "/aws/apigateway/${local.name_prefix}-ws"
  retention_in_days = var.log_retention_days

  tags = { Name = "${local.name_prefix}-ws-access" }
}
