# --- Drill HTTP API ------------------------------------------------------------
# Separate from the shop API that the drill breaks. Web routes use the core Cognito JWT; script and
# MCP routes use IAM (SigV4). Both families reach the same drill-api handler.

locals {
  jwt_routes = toset([
    "GET /v0/web/drills/scenarios",
    "GET /v0/web/drills/scenarios/{id}/intro",
    "GET /v0/web/drills",
    "GET /v0/web/drills/{runId}",
    "POST /v0/web/drills",
    "POST /v0/web/drills/{runId}/end",
  ])

  iam_routes = toset([
    "POST /v0/drills",
    "POST /v0/drills/{runId}/end",
    "GET /v0/drills",
    "GET /v0/drills/{runId}",
  ])

  # vite dev only; fixture mode (5174) makes no request.
  web_origins = [trimsuffix(var.core.web_url, "/"), "http://localhost:5173"]
}

resource "aws_apigatewayv2_api" "drill" {
  name          = "${var.name_prefix}-drill"
  description   = "Nightmare Drill API (demo side; the core never calls it)."
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = local.web_origins
    allow_headers = ["authorization", "content-type"]
    allow_methods = ["GET", "POST"]
    max_age       = 300
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-drill" })
}

resource "aws_apigatewayv2_authorizer" "jwt" {
  api_id           = aws_apigatewayv2_api.drill.id
  name             = "core-cognito-jwt"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = local.cognito_issuer
    audience = [var.core.user_pool_client_id] # Same as the core's web routes (access token client_id).
  }
}

resource "aws_apigatewayv2_integration" "drill_api" {
  api_id                 = aws_apigatewayv2_api.drill.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.fn["drill-api"].invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "jwt" {
  for_each = local.jwt_routes

  api_id             = aws_apigatewayv2_api.drill.id
  route_key          = each.value
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.jwt.id
  target             = "integrations/${aws_apigatewayv2_integration.drill_api.id}"
}

resource "aws_apigatewayv2_route" "iam" {
  for_each = local.iam_routes

  api_id             = aws_apigatewayv2_api.drill.id
  route_key          = each.value
  authorization_type = "AWS_IAM" # Unsigned callers get API Gateway's 403.
  target             = "integrations/${aws_apigatewayv2_integration.drill_api.id}"
}

# Virtual phone audio: own integration so the request never reaches drill-api.
resource "aws_apigatewayv2_integration" "operator_audio" {
  api_id                 = aws_apigatewayv2_api.drill.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.fn["operator-audio"].invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "operator_audio" {
  api_id             = aws_apigatewayv2_api.drill.id
  route_key          = "GET /v0/web/operator-audio/{incidentId}/{tier}"
  authorization_type = "JWT" # No token: API Gateway answers 401, the handler is not called.
  authorizer_id      = aws_apigatewayv2_authorizer.jwt.id
  target             = "integrations/${aws_apigatewayv2_integration.operator_audio.id}"
}

resource "aws_apigatewayv2_stage" "drill" {
  api_id      = aws_apigatewayv2_api.drill.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 20 # A handful of devices polling every 5-30 s.
    throttling_rate_limit  = 10
  }

  # Fixed field list: no headers, no identity.
  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.drill["drill-api-access"].arn
    format = jsonencode({
      requestId          = "$context.requestId"
      routeKey           = "$context.routeKey"
      status             = "$context.status"
      responseLatency    = "$context.responseLatency"
      integrationLatency = "$context.integrationLatency"
      integrationError   = "$context.integrationErrorMessage"
      authorizerError    = "$context.authorizer.error"
    })
  }

  tags = merge(var.tags, { Name = "${var.name_prefix}-drill-default" })
}

resource "aws_lambda_permission" "api" {
  statement_id  = "AllowDrillHttpApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn["drill-api"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.drill.execution_arn}/*/*"
}

resource "aws_lambda_permission" "operator_audio" {
  statement_id  = "AllowDrillHttpApiInvokeOperatorAudio"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn["operator-audio"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.drill.execution_arn}/*/GET/v0/web/operator-audio/*"
}
