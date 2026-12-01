# Core HTTP API. IAM-protected routes:
#   POST /v0/incident-events -> ingest (M2)
#   POST /v0/acks            -> ack-api (M3)
# JWT-protected routes for the control room (M7): local.web_routes.
# Plus the control room WebSocket API (M7), at the end of this file.
# Anything else gets a 404 from API Gateway.

resource "aws_apigatewayv2_api" "core" {
  name          = "${local.name_prefix}-core"
  description   = "Sirenus core API (incident event ingest, acks, control room)."
  protocol_type = "HTTP"

  # M7: API Gateway answers preflight itself. IAM routes are never called from a browser, so this does
  # not weaken them.
  cors_configuration {
    allow_origins = local.web_origins
    allow_headers = ["authorization", "content-type"]
    allow_methods = ["GET", "POST"]
    max_age       = 300
  }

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
    # M7: sized for ~20 devices on the shared demo account: a screen load is a handful of GETs.
    throttling_burst_limit = 100
    throttling_rate_limit  = 50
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

# --- M7 Control room: JWT routes (docs/briefs/m7-control-room-infra.md §5) --------------------

resource "aws_apigatewayv2_authorizer" "web" {
  api_id           = aws_apigatewayv2_api.core.id
  name             = "cognito-jwt"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = "https://${aws_cognito_user_pool.web.endpoint}"
    audience = [aws_cognito_user_pool_client.web.id] # Matched against client_id of access tokens.
  }
}

resource "aws_apigatewayv2_integration" "web" {
  for_each = toset(["web-read", "web-context"])

  api_id                 = aws_apigatewayv2_api.core.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.fn[each.key].invoke_arn
  payload_format_version = "2.0"
}

# No authorization_scopes on purpose (locals.tf, web_routes).
resource "aws_apigatewayv2_route" "web" {
  for_each = local.web_routes

  api_id             = aws_apigatewayv2_api.core.id
  route_key          = "${each.value.method} ${each.value.path}"
  authorization_type = "JWT"
  authorizer_id      = aws_apigatewayv2_authorizer.web.id
  target             = "integrations/${each.value.fn == "ack-api" ? aws_apigatewayv2_integration.ack.id : aws_apigatewayv2_integration.web[each.value.fn].id}"
}

resource "aws_lambda_permission" "api_web" {
  for_each = local.web_routes

  statement_id  = "AllowCoreHttpApiWeb-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn[each.value.fn].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.core.execution_arn}/*/${each.value.method}${each.value.path}"
}

# --- M7 Control room: WebSocket API (docs/briefs/m7-control-room-infra.md §6) ------------------
# Browser -> $connect (ws-authorizer) / $disconnect -> ws-connect -> web table (CONN items).
# Incidents table stream (E# inserts) -> ws-push -> PostToConnection. The browser only listens.

resource "aws_apigatewayv2_api" "ws" {
  name                       = "${local.name_prefix}-ws"
  description                = "Sirenus control room WebSocket (timeline events, server to browser)."
  protocol_type              = "WEBSOCKET"
  route_selection_expression = "$request.body.action"

  tags = { Name = "${local.name_prefix}-ws" }
}

resource "aws_apigatewayv2_authorizer" "ws" {
  api_id           = aws_apigatewayv2_api.ws.id
  name             = "cognito-access-token"
  authorizer_type  = "REQUEST"
  authorizer_uri   = aws_lambda_function.fn["ws-authorizer"].invoke_arn
  identity_sources = ["route.request.querystring.token"] # No token: 401 without an invoke.
}

resource "aws_apigatewayv2_integration" "ws_connect" {
  api_id             = aws_apigatewayv2_api.ws.id
  integration_type   = "AWS_PROXY"
  integration_method = "POST"
  integration_uri    = aws_lambda_function.fn["ws-connect"].invoke_arn
}

resource "aws_apigatewayv2_route" "ws_connect" {
  api_id             = aws_apigatewayv2_api.ws.id
  route_key          = "$connect"
  authorization_type = "CUSTOM"
  authorizer_id      = aws_apigatewayv2_authorizer.ws.id
  target             = "integrations/${aws_apigatewayv2_integration.ws_connect.id}"
}

resource "aws_apigatewayv2_route" "ws_disconnect" {
  #checkov:skip=CKV_AWS_309:API Gateway allows no authorizer on $disconnect; only an authorized connection can reach it.
  api_id    = aws_apigatewayv2_api.ws.id
  route_key = "$disconnect"
  target    = "integrations/${aws_apigatewayv2_integration.ws_connect.id}"
}

# Keep-alive: the browser sends {"action":"ping"} every 30 s and expects {"type":"pong"} back. A MOCK
# integration answers in API Gateway itself (no Lambda, no table write). It lets the browser notice a
# dead socket that never got a close frame (2026-11-29: "Live" with no events after a server-side
# $disconnect), and the traffic keeps the 10-minute idle timeout from closing a quiet socket.
# Brief: docs/briefs/m8-drill-fix-2.md.
resource "aws_apigatewayv2_integration" "ws_ping" {
  api_id                        = aws_apigatewayv2_api.ws.id
  integration_type              = "MOCK"
  template_selection_expression = "200"
  request_templates             = { "200" = jsonencode({ statusCode = 200 }) }
}

resource "aws_apigatewayv2_integration_response" "ws_ping" {
  api_id                        = aws_apigatewayv2_api.ws.id
  integration_id                = aws_apigatewayv2_integration.ws_ping.id
  integration_response_key      = "$default"
  template_selection_expression = "200"
  response_templates            = { "200" = jsonencode({ type = "pong" }) }
}

resource "aws_apigatewayv2_route" "ws_ping" {
  #checkov:skip=CKV_AWS_309:API Gateway runs authorizers on $connect only; only an authorized connection can send.
  api_id                              = aws_apigatewayv2_api.ws.id
  route_key                           = "ping"
  target                              = "integrations/${aws_apigatewayv2_integration.ws_ping.id}"
  route_response_selection_expression = "$default"
}

resource "aws_apigatewayv2_route_response" "ws_ping" {
  api_id             = aws_apigatewayv2_api.ws.id
  route_id           = aws_apigatewayv2_route.ws_ping.id
  route_response_key = "$default"
}

resource "aws_lambda_permission" "ws_authorizer" {
  statement_id  = "AllowWsApiAuthorizer"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn["ws-authorizer"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws.execution_arn}/authorizers/${aws_apigatewayv2_authorizer.ws.id}"
}

resource "aws_lambda_permission" "ws_connect" {
  for_each = { connect = "$connect", disconnect = "$disconnect" }

  statement_id  = "AllowWsApi-${each.key}"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.fn["ws-connect"].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.ws.execution_arn}/${local.ws_stage_name}/${each.value}"
}

# The token is in the query string, so no log may hold it (requirement 19.5): the access log is a
# fixed field list with no path, query string or identity, and execution logging, which prints the
# request, stays off. Add no field that can carry the request. The two disconnect fields hold only the
# close code and API Gateway's reason text (why a socket was closed: idle, client, 2-hour limit).
resource "aws_apigatewayv2_stage" "ws" {
  api_id      = aws_apigatewayv2_api.ws.id
  name        = local.ws_stage_name
  auto_deploy = true

  tags = { Name = "${local.name_prefix}-ws-${local.ws_stage_name}" }

  default_route_settings {
    logging_level            = "OFF"
    data_trace_enabled       = false
    detailed_metrics_enabled = false
    throttling_burst_limit   = 50
    throttling_rate_limit    = 20
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.ws_access.arn
    format = jsonencode({
      requestId        = "$context.requestId"
      connectionId     = "$context.connectionId"
      eventType        = "$context.eventType"
      routeKey         = "$context.routeKey"
      status           = "$context.status"
      integrationError = "$context.integrationErrorMessage"
      authError        = "$context.authorizer.error"
      disconnectCode   = "$context.disconnectStatusCode"
      disconnectReason = "$context.disconnectReason"
    })
  }

  # Routes first: a WebSocket API without routes cannot be deployed.
  depends_on = [
    aws_api_gateway_account.this,
    aws_apigatewayv2_route.ws_connect,
    aws_apigatewayv2_route.ws_disconnect,
    aws_apigatewayv2_route.ws_ping,
  ]
}

# --- M7 Control room: API Gateway account logging role ------------------------------------------
# Unlike HTTP APIs, a WebSocket stage with access logs needs the CloudWatch role in the API Gateway
# account settings ("CloudWatch Logs role ARN must be set in account settings"). That setting is one
# per account and region: set manage_api_gateway_account = false if the account already has one.
# The role is in iam.tf.

resource "aws_api_gateway_account" "this" {
  count = var.manage_api_gateway_account ? 1 : 0

  cloudwatch_role_arn = aws_iam_role.api_gateway_logs[0].arn

  depends_on = [aws_iam_role_policy_attachment.api_gateway_logs]
}
