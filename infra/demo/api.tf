# One HTTP API, two routes. Anything else gets a 404 from API Gateway.

locals {
  routes = {
    catalog  = "GET /catalog"
    checkout = "POST /checkout"
  }
}

resource "aws_apigatewayv2_api" "shop" {
  name          = "${local.name_prefix}-shop"
  description   = "demo-harness target app."
  protocol_type = "HTTP"

  tags = { Name = "${local.name_prefix}-shop" }
}

resource "aws_apigatewayv2_integration" "fn" {
  for_each = local.routes

  api_id                 = aws_apigatewayv2_api.shop.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.fn[each.key].invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "fn" {
  #checkov:skip=CKV_AWS_309:Public demo target app; load gen and judges call it without auth.
  for_each = local.routes

  api_id    = aws_apigatewayv2_api.shop.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.fn[each.key].id}"
}

# Named under /aws/lambda/<prefix>- on purpose: that is the page alarms' sirenus:logs prefix, so the
# Incident screen's error logs include these lines. A FIS invocation-error fault (The Regex) stops the
# checkout handler from running, so the gateway's "FIS Injected Fault" line is the only error log.
resource "aws_cloudwatch_log_group" "api_access" {
  #checkov:skip=CKV_AWS_158:Access logs hold no secrets; AWS-managed encryption is enough.
  #checkov:skip=CKV_AWS_338:Short retention keeps demo cost down.
  name              = "/aws/lambda/${local.name_prefix}-shop-access"
  retention_in_days = var.log_retention_days

  tags = { Name = "${local.name_prefix}-shop-access" }
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.shop.id
  name        = "$default"
  auto_deploy = true

  tags = { Name = "${local.name_prefix}-shop-default" }

  default_route_settings {
    detailed_metrics_enabled = true # Per-route 5xx and Latency (p99) for M2 alarms.
    throttling_burst_limit   = 50
    throttling_rate_limit    = 20
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api_access.arn
    # No key may contain error/exception/fatal/timeout: the Incident screen's filter (case-insensitive)
    # would then match every line, 200s included. Only the value of `integrationMessage` should match.
    format = jsonencode({
      requestId          = "$context.requestId"
      routeKey           = "$context.routeKey"
      status             = "$context.status"
      responseLatency    = "$context.responseLatency"
      integrationLatency = "$context.integrationLatency"
      integrationMessage = "$context.integrationErrorMessage"
    })
  }
}

resource "aws_lambda_permission" "api" {
  for_each = local.routes

  statement_id  = "AllowHttpApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.shop.execution_arn}/*/*"
}
