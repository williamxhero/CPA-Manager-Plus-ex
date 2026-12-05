package balance

import (
	"bytes"
	"encoding/json"
)

// ObservedNewAPITokenUsageContract is the configuration a live contract probe
// justifies. InstanceVersion records the provenance of the confirmation
// ("observed"), not a remote version string, and no conversion profile, rate or
// currency is implied: total_available stays a native newapi_quota integer.
func ObservedNewAPITokenUsageContract() *NewAPIConfig {
	return &NewAPIConfig{
		NativeUnit:        "newapi_quota",
		ProtocolConfirmed: true,
		InstanceVersion:   "observed:newapi-token-usage-v1",
		Auth:              NewAPIInferenceKeyReadOnlyV1,
	}
}

// parseNewAPITokenUsageContract accepts only the token_usage wire contract that
// was observed on the relay hosts: boolean code true, a null/absent error,
// object "token_usage", the unlimited flag, and an integral native quota when
// the token is limited. Quota is a protocol unit, never a money amount, and
// total_granted/total_used are totals rather than remaining value.
func parseNewAPITokenUsageContract(body []byte) (fields []string, ok bool) {
	if !newAPIUnambiguousJSON(body) {
		return nil, false
	}
	var doc struct {
		Code    json.RawMessage `json:"code"`
		Error   json.RawMessage `json:"error"`
		Success *bool           `json:"success"`
		Data    struct {
			Object         string          `json:"object"`
			TotalAvailable json.RawMessage `json:"total_available"`
			TotalGranted   json.RawMessage `json:"total_granted"`
			TotalUsed      json.RawMessage `json:"total_used"`
			Unlimited      *bool           `json:"unlimited_quota"`
		} `json:"data"`
	}
	if json.Unmarshal(body, &doc) != nil {
		return nil, false
	}
	if string(bytes.TrimSpace(doc.Code)) != "true" {
		return nil, false
	}
	if len(doc.Error) > 0 && string(bytes.TrimSpace(doc.Error)) != "null" {
		return nil, false
	}
	if doc.Success != nil && !*doc.Success {
		return nil, false
	}
	if doc.Data.Object != "token_usage" || doc.Data.Unlimited == nil {
		return nil, false
	}
	fields = []string{"code", "data.object"}
	if _, ok := integralJSONQuota(doc.Data.TotalAvailable); ok {
		fields = append(fields, "data.total_available")
	}
	if *doc.Data.Unlimited {
		fields = append(fields, "data.unlimited_quota")
		if _, ok := integralJSONQuota(doc.Data.TotalGranted); ok {
			fields = append(fields, "data.total_granted")
		}
		if _, ok := integralJSONQuota(doc.Data.TotalUsed); ok {
			fields = append(fields, "data.total_used")
		}
		return fields, true
	}
	if len(fields) != 3 {
		// A limited token without an integral remaining quota proves nothing.
		return nil, false
	}
	return fields, true
}

// integralJSONQuota accepts an unquoted integral JSON number only. A string or
// fractional quota would need a money/unit interpretation the probe cannot make.
func integralJSONQuota(raw json.RawMessage) (string, bool) {
	token := bytes.TrimSpace(raw)
	if len(token) == 0 || token[0] == '"' || bytes.ContainsAny(token, ".eE") {
		return "", false
	}
	return newAPIInt(token)
}
