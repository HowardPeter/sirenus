# Core HTTP API. IAM-protected routes:
#   POST /v0/incident-events -> ingest (M2)
#   POST /v0/acks            -> ack-api (M3)
# Anything else gets a 404 from API Gateway.

resource "aws_apigatewayv2_api" "core" {
  name          = "${local.name_prefix}-core"
  description   = "Sirenus core API (incident event ingest, acks)."
  protocol_type = "HTTP"

  tags = { Name = "${local.name_prefix}-core" }
}

resource "aws_apigatewayv2_integration" "ingest" {
  api_id                 = aws_apigatewayv2_api.core.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.fn["ingest"].invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "ingest" {
  api_id             = aws_apigatewayv2_api.core.id
  route_key          = local.ingest_route_key
  authorization_type = "AWS_IAM" # Unsigned callers are rejected before the handler runs.
  target             = "integrations/${aws_apigatewayv2_integration.ingest.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.core.id
  name        = "$default"
  auto_deploy = true

  tags = { Name = "${local.name_prefix}-core-default" }

  default_route_settings {
    throttling_burst_limit = 50
    throttling_rate_limit  = 20
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.api_access.arn
    format = jsonencode({
      requestId          = "$context.requestId"
      routeKey           = "$context.routeKey"
      status             = "$context.status"
      responseLatency    = "$context.responseLatency"
      integrationLatency = "$context.integrationLatency"
      integrationError   = "$context.integrationErrorMessage"
      authError          = "$context.authorizer.error"
      callerArn          = "$context.identity.userArn"
    })
  }
}

resource "aws_lambda_permission" "api_ingest" {
  statement_id  = "AllowCoreHttpApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn["ingest"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.core.execution_arn}/*/POST/${local.ingest_path}"
}

# --- Ack route (M3) ----------------------------------------------------------------

resource "aws_apigatewayv2_integration" "ack" {
  api_id                 = aws_apigatewayv2_api.core.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.fn["ack-api"].invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "ack" {
  api_id             = aws_apigatewayv2_api.core.id
  route_key          = local.ack_route_key
  authorization_type = "AWS_IAM" # Unsigned callers get API Gateway's 403.
  target             = "integrations/${aws_apigatewayv2_integration.ack.id}"
}

resource "aws_lambda_permission" "api_ack" {
  statement_id  = "AllowCoreHttpApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn["ack-api"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.core.execution_arn}/*/POST/${local.ack_path}"
}
