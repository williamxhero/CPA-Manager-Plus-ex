package credentialpolicy

import (
	"context"

	a "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialpolicy/association"
	cq "github.com/seakee/cpa-manager-plus/apps/manager-server/internal/service/credentialquota"
	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/store"
)

type acceptedAssociation struct {
	Source   cq.Source           `json:"source"`
	Result   a.Result            `json:"result"`
	Value    ValueClassification `json:"value"`
	Decision EvidenceDecision    `json:"decision"`
}

func (s *Service) officialPrerequisite(ctx context.Context, state Status) (store.CredentialAssociationEvidence, error) {
	return store.CredentialAssociationEvidence{}, &UnavailableError{Reason: "paid_access_observation_retired"}
}
