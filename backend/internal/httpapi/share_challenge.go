package httpapi

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	shareChallengeAlgorithm = "SHA-256"
	shareChallengeMaxNumber = 500000
	shareChallengeLifetime  = 2 * time.Minute
	shareChallengeSeedBytes = 16
	// 秒数与答案直接拼接参与哈希；固定秒数字段宽度，防止在两者之间移动数字来延长有效期。
	shareChallengeExpiryDigits = 19
)

type shareChallenge struct {
	Algorithm string `json:"algorithm"`
	Challenge string `json:"challenge"`
	Salt      string `json:"salt"`
	Signature string `json:"signature"`
}

type shareChallengeSolution struct {
	shareChallenge
	Number *int `json:"number"`
}

type shareChallenges struct {
	key  [32]byte
	mu   sync.Mutex
	used map[string]int64
	stop context.CancelFunc
}

func newShareChallenges() *shareChallenges {
	ctx, stop := context.WithCancel(context.Background())
	c := &shareChallenges{used: make(map[string]int64), stop: stop}
	rand.Read(c.key[:])
	go func() {
		ticker := time.NewTicker(time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-ticker.C:
				c.prune(now.Unix())
			}
		}
	}()
	return c
}

func (c *shareChallenges) prune(now int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for challenge, expiry := range c.used {
		if expiry <= now {
			delete(c.used, challenge)
		}
	}
}

func shareChallengeHash(salt string, number int) string {
	hash := sha256.Sum256([]byte(salt + strconv.Itoa(number)))
	return hex.EncodeToString(hash[:])
}

func (c *shareChallenges) sign(challenge string) []byte {
	mac := hmac.New(sha256.New, c.key[:])
	_, _ = mac.Write([]byte(challenge))
	return mac.Sum(nil)
}

func (c *shareChallenges) issue(w http.ResponseWriter, _ *http.Request) {
	var seed [shareChallengeSeedBytes]byte
	rand.Read(seed[:])
	salt := hex.EncodeToString(seed[:]) + "?expires=" + fmt.Sprintf("%0*d", shareChallengeExpiryDigits, time.Now().Add(shareChallengeLifetime).Unix())
	number, err := rand.Int(rand.Reader, big.NewInt(shareChallengeMaxNumber+1))
	if err != nil {
		writeError(w, 500, "internal_error", "人机验证失败，请重试", nil)
		return
	}
	challenge := shareChallengeHash(salt, int(number.Int64()))
	writeJSON(w, 200, struct {
		shareChallenge
		MaxNumber int `json:"maxnumber"`
	}{shareChallenge{shareChallengeAlgorithm, challenge, salt, hex.EncodeToString(c.sign(challenge))}, shareChallengeMaxNumber})
}

func (c *shareChallenges) verify(payload string) bool {
	decoded, err := base64.StdEncoding.DecodeString(payload)
	if err != nil {
		return false
	}
	var solution shareChallengeSolution
	if json.Unmarshal(decoded, &solution) != nil || solution.Algorithm != shareChallengeAlgorithm || solution.Number == nil || *solution.Number < 0 || *solution.Number > shareChallengeMaxNumber {
		return false
	}
	signature, err := hex.DecodeString(solution.Signature)
	if err != nil || !hmac.Equal(signature, c.sign(solution.Challenge)) || shareChallengeHash(solution.Salt, *solution.Number) != solution.Challenge {
		return false
	}
	seed, rawExpiry, _ := strings.Cut(solution.Salt, "?expires=")
	if len(seed) != 2*shareChallengeSeedBytes || len(rawExpiry) != shareChallengeExpiryDigits {
		return false
	}
	expires, err := strconv.ParseInt(rawExpiry, 10, 64)
	if err != nil {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if expires <= time.Now().Unix() {
		return false
	}
	if _, used := c.used[solution.Challenge]; used {
		return false
	}
	c.used[solution.Challenge] = expires
	return true
}
