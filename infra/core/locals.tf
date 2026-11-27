data "aws_caller_identity" "current" {}
data "aws_partition" "current" {}

locals {
  name_prefix = "${var.project_name}-${var.env}"
  dist_dir    = "${path.module}/../../services/dist"
  asl_path    = "${path.module}/../../services/state-machine/escalation.asl.json"

  ingest_route_key = "POST /v0/incident-events"
  ingest_path      = "v0/incident-events" # No leading slash: the $default stage invoke_url ends with "/".
  ack_route_key    = "POST /v0/acks"
  ack_path         = "v0/acks"

  # Built from the name, not read from aws_sfn_state_machine: ingest's env and IAM need it, and the
  # state machine references aws_lambda_function.fn (one graph node for all functions), so a
  # reference would be a cycle. A postcondition on the state machine checks the two match.
  state_machine_name    = "${local.name_prefix}-escalation"
  state_machine_arn     = "arn:${data.aws_partition.current.partition}:states:${var.region}:${data.aws_caller_identity.current.account_id}:stateMachine:${local.state_machine_name}"
  execution_arn_pattern = "arn:${data.aws_partition.current.partition}:states:${var.region}:${data.aws_caller_identity.current.account_id}:execution:${local.state_machine_name}:*"

  # Common start of every SSM name. notify-call gets it as SSM_PREFIX and appends fixed suffixes
  # (services/notify-call/config.ts), so no env is hard-coded in code.
  ssm_prefix = "/${var.project_name}/${var.env}"

  # Created by scripts/seed-roster (SecureString, placeholder value), not Terraform: an
  # aws_ssm_parameter would refresh the real phone number into state.
  roster_phone_params = {
    tier1 = "${local.ssm_prefix}/roster/tier1/phone"
    tier2 = "${local.ssm_prefix}/roster/tier2/phone"
  }

  # M4: Terraform-managed String parameters (ssm.tf). Not secrets; real values, no ignore_changes.
  connect_params = {
    instance_id = "${local.ssm_prefix}/connect/instance-id"
    flow_id     = "${local.ssm_prefix}/connect/operator-flow-id"
    voice       = "${local.ssm_prefix}/operator/voice"
  }

  # M4: SecureString created by scripts/seed-roster (PLACEHOLDER if missing), never by Terraform,
  # so the claimed number never reaches state. Terraform knows only the name.
  source_number_param = "${local.ssm_prefix}/connect/source-number"

  # Must not start with var.page_alarm_prefix (precondition in alarms.tf): Sirenus cannot page
  # about its own broken call path.
  call_start_failed_alarm_name = "${local.name_prefix}-call-start-failed"

  table_env = { TABLE_NAME = aws_dynamodb_table.main.name }

  # M6 Beacon (docs/briefs/m6-beacon-infra.md). The topic value is owned by contracts/device-signal.
  iot_arn_prefix   = "arn:${data.aws_partition.current.partition}:iot:${var.region}:${data.aws_caller_identity.current.account_id}"
  signal_topic     = "sirenus/signal"
  signal_topic_arn = "${local.iot_arn_prefix}:topic/${local.signal_topic}"

  # Read by publishLight at call time (design "Configuration"); a missing value only logs
  # light_config_missing, so the core deploys without devices.
  light_env = {
    IOT_DATA_ENDPOINT = data.aws_iot_endpoint.ats.endpoint_address
    SIGNAL_TOPIC      = local.signal_topic
  }

  # Functions that publish the light state: notify-light (levels 2, 3), ingest (resolve, level 0).
  light_publishers = ["notify-light", "ingest"]

  device_param_prefix = "${local.ssm_prefix}/devices"

  # Must not start with var.page_alarm_prefix (precondition in alarms.tf).
  light_publish_failed_alarm_name = "${local.name_prefix}-light-publish-failed"

  # M7 Control room (docs/briefs/m7-control-room-infra.md).
  incidents_gsi_name = "by-time"

  # Route key -> function. JWT-protected, no scopes: code-flow tokens carry openid email, golden-path
  # tokens carry aws.cognito.signin.user.admin, and both must pass.
  web_routes = {
    incidents = { method = "GET", path = "/v0/incidents", fn = "web-read" }
    incident  = { method = "GET", path = "/v0/incidents/{id}", fn = "web-read" }
    review    = { method = "GET", path = "/v0/review", fn = "web-read" }
    context   = { method = "GET", path = "/v0/incidents/{id}/context", fn = "web-context" }
    ack       = { method = "POST", path = "/v0/web/acks", fn = "ack-api" }
  }

  web_url     = "https://${aws_cloudfront_distribution.web.domain_name}"
  web_origins = compact([local.web_url, var.web_dev_origin])
  # Cognito compares the whole string. The web takes the code at /callback (web/src/auth/session.ts
  # CALLBACK_PATH) and signs out to "<origin>/"; the bare origin is kept for logout as well.
  web_callback_urls = [for o in local.web_origins : "${o}/callback"]
  web_logout_urls   = flatten([for o in local.web_origins : [o, "${o}/"]])

  # Built from the API id and the stage name, not from the stage resource: the stage depends on the
  # routes, which depend on aws_lambda_function.fn, whose env holds WS_ENDPOINT (cycle).
  ws_stage_name = "v0"
  ws_url        = "${aws_apigatewayv2_api.ws.api_endpoint}/${local.ws_stage_name}"
  ws_endpoint   = "${replace(aws_apigatewayv2_api.ws.api_endpoint, "wss://", "https://")}/${local.ws_stage_name}"

  cognito_domain_prefix = var.cognito_domain_prefix != "" ? var.cognito_domain_prefix : "${local.name_prefix}-${data.aws_caller_identity.current.account_id}"
  cognito_domain        = "${aws_cognito_user_pool_domain.web.domain}.auth.${var.region}.amazoncognito.com"
  cognito_demo_group    = "demo"

  # SecureString created by scripts/add-operator.sh --demo, never by Terraform (state).
  demo_password_param = "${local.ssm_prefix}/web/demo-password"

  web_table_env = { WEB_TABLE_NAME = aws_dynamodb_table.web.name }

  # Item actions on the web table (CONN, CTX#, MET#) per function.
  web_table_actions = {
    web-read    = ["dynamodb:BatchGetItem", "dynamodb:PutItem"]
    web-context = ["dynamodb:GetItem", "dynamodb:PutItem"]
    ws-connect  = ["dynamodb:PutItem", "dynamodb:DeleteItem"]
    ws-push     = ["dynamodb:Query", "dynamodb:DeleteItem"]
  }

  # Item actions for engine writes. TransactWriteItems has no IAM action of its own: it needs the
  # per-item actions of what it writes. Nobody gets Scan.
  ddb_engine_actions = [
    "dynamodb:GetItem",
    "dynamodb:PutItem",
    "dynamodb:UpdateItem",
    "dynamodb:ConditionCheckItem",
  ]

  # Lambdas (services/). Sizing and env from docs/briefs/m2-escalation-adapter-infra.md and
  # docs/briefs/m3-escalation-engine-infra.md, docs/briefs/m4-voice-operator-infra.md and
  # docs/briefs/m7-control-room-infra.md.
  functions = {
    # Worst case: 2 attempts x 5 s + 1 s delay = 11 s, plus ~4 s for first credential resolution,
    # DNS/TLS and logging. Do not go below 12 s.
    cloudwatch-adapter = {
      description = "M2 adapter: CloudWatch alarm state change -> signed incident event -> core ingest."
      memory_mb   = 256
      timeout_s   = 15
      env         = { INGEST_URL = "${aws_apigatewayv2_stage.default.invoke_url}${local.ingest_path}" }
      ddb_actions = []
    }
    # Open: transaction + StartExecution. Resolve: transaction + StopExecution.
    ingest = {
      description = "M3 ingest: validates an incident event, opens or resolves the incident, starts or stops the escalation."
      memory_mb   = 256
      timeout_s   = 10
      env = merge(local.table_env, local.light_env, {
        STATE_MACHINE_ARN  = local.state_machine_arn
        TIER1_WAIT_SECONDS = tostring(var.tier1_wait_seconds)
        TIER2_WAIT_SECONDS = tostring(var.tier2_wait_seconds)
      })
      ddb_actions = concat(local.ddb_engine_actions, ["dynamodb:DeleteItem"])
    }
    ack-api = {
      description = "M3 ack API: POST /v0/acks, records the ack and releases the live wait."
      memory_mb   = 256
      timeout_s   = 10
      env         = local.table_env
      ddb_actions = local.ddb_engine_actions
    }
    notify-light = {
      description = "M3/M6 step: sets the beacon level for the tier, writes light_set and publishes the light state."
      memory_mb   = 256
      timeout_s   = 10
      env         = merge(local.table_env, local.light_env)
      ddb_actions = local.ddb_engine_actions
    }
    # Code has a 5 s deadline for the whole real call start; 10 s leaves margin for a cold start.
    notify-call = {
      description = "M3/M4 step: reads the tier roster, writes call_requested, stores the wait token; in real mode places the Connect call."
      memory_mb   = 256
      timeout_s   = 10
      env = merge(local.table_env, {
        CALL_MODE  = var.call_mode
        SSM_PREFIX = local.ssm_prefix
      })
      ddb_actions = local.ddb_engine_actions
    }
    mark-wait-ended = {
      description = "M3 step: a tier wait ended without ack (escalated or unacknowledged)."
      memory_mb   = 256
      timeout_s   = 10
      env         = local.table_env
      ddb_actions = local.ddb_engine_actions
    }
    # M4 Flow_Lambda (key 1). 5 s matches the flow's Lambda limit; the code stops at 4 s.
    # No table, no SSM: it only posts a signed ack.
    operator-flow-ack = {
      description = "M4 Flow_Lambda: key 1 in the Operator flow -> signed POST /v0/acks with channel phone and tier."
      memory_mb   = 256
      timeout_s   = 5
      env         = { ACK_URL = "${aws_apigatewayv2_stage.default.invoke_url}${local.ack_path}" }
      ddb_actions = []
    }
    # M7 Control room: the five functions below.
    web-read = {
      description = "M7 read API: incident list, one incident with its timeline, review metrics."
      memory_mb   = 256
      timeout_s   = 10
      env         = merge(local.table_env, local.web_table_env, { INDEX_NAME = local.incidents_gsi_name })
      ddb_actions = ["dynamodb:GetItem", "dynamodb:Query"]
    }
    # Logs Insights poll cap about 8 s plus CloudTrail; stays under the 30 s HTTP API limit.
    web-context = {
      description = "M7 context: error logs and CloudTrail changes around one incident, cached in the web table."
      memory_mb   = 256
      timeout_s   = 20
      env         = merge(local.table_env, local.web_table_env, { CONTEXT_WINDOW_MINUTES = tostring(var.context_window_minutes) })
      ddb_actions = ["dynamodb:GetItem", "dynamodb:Query"]
    }
    ws-connect = {
      description = "M7 WebSocket $connect/$disconnect: stores and deletes the connection."
      memory_mb   = 128
      timeout_s   = 5
      env         = local.web_table_env
      ddb_actions = []
    }
    ws-authorizer = {
      description = "M7 WebSocket $connect authorizer: verifies the Cognito access token."
      memory_mb   = 128
      timeout_s   = 5
      env = {
        USER_POOL_ID        = aws_cognito_user_pool.web.id
        USER_POOL_CLIENT_ID = aws_cognito_user_pool_client.web.id
      }
      ddb_actions = []
    }
    # Batch of up to 10 events x connections.
    ws-push = {
      description = "M7 push: new timeline events from the table stream to every WebSocket connection."
      memory_mb   = 256
      timeout_s   = 30
      env         = merge(local.web_table_env, { WS_ENDPOINT = local.ws_endpoint })
      ddb_actions = []
    }
  }

  # Invoked by the state machine.
  step_functions   = ["notify-light", "notify-call", "mark-wait-ended"]
  m3_new_functions = concat(["ack-api"], local.step_functions)
  m7_functions     = ["web-read", "web-context", "ws-connect", "ws-authorizer", "ws-push"]
}
