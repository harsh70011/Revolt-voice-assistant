const express = require('express');
const WebSocket = require('ws');
const http = require('http');
const path = require('path');
const cors = require('cors');
require('dotenv').config();

const app = express();
const server = http.createServer(app);

app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const clientWss = new WebSocket.Server({ 
    server,
    path: '/client'
});

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if (!GEMINI_API_KEY) {
    console.error(' GEMINI_API_KEY environment variable is required');
    process.exit(1);
}

const REVOLT_KNOWLEDGE_BASE = `
REVOLT MOTORS KEY INFORMATION:
- Founded 2019, India's first AI-enabled electric motorcycle company
- Products: RV400 (premium, 150km range, 85km/h), RV1+ (₹1,04,990, 100km range)
- Features: Voice commands, mobile app, GPS, anti-theft, 8-year battery warranty
- 50+ showrooms across India, EMI from ₹2,999/month
- Zero emissions, minimal maintenance, government subsidies available
`;

const clientSessions = new Map();

class InterruptibleAISession {
    constructor(clientWs) {
        this.clientWs = clientWs;
        this.conversationHistory = [];
        this.isProcessing = false;
        this.currentRequestId = null;
        
        this.sendToClient({
            type: 'status',
            message: 'Connected and ready',
            connected: true
        });
        
        console.log(' Interruptible AI session ready');
    }

    handleInterruption() {
        console.log(' Handling interruption...');
        
        this.isProcessing = false;
        this.currentRequestId = null;
        
        this.sendToClient({
            type: 'interrupted'
        });
        
        console.log(' Interruption handled');
    }

    async processTextInput(userText, requestId = Date.now()) {
        console.log(' Processing user input:', userText);
        
        this.currentRequestId = requestId;
        this.isProcessing = true;
        
        if (!userText || userText.trim().length < 2) {
            if (this.currentRequestId === requestId) {
                return this.generateResponse("I didn't catch that clearly. Could you please repeat your question?", requestId);
            }
            return;
        }

        try {
            this.conversationHistory.push({
                role: 'user',
                content: userText.trim()
            });

            if (this.conversationHistory.length > 6) {
                this.conversationHistory = this.conversationHistory.slice(-6);
            }

            if (this.currentRequestId !== requestId) {
                console.log(' Request was interrupted, skipping...');
                return;
            }

            const response = await this.getAIResponse(userText.trim(), requestId);
            
            if (this.currentRequestId === requestId) {
                this.conversationHistory.push({
                    role: 'assistant',
                    content: response
                });

                this.generateResponse(response, requestId);
            } else {
                console.log(' Request was interrupted during processing');
            }

        } catch (error) {
            console.error(' Error processing input:', error);
            if (this.currentRequestId === requestId) {
                const fallback = this.getBasicFallback(userText.trim());
                this.generateResponse(fallback, requestId);
            }
        }
    }

    async getAIResponse(userText, requestId) {
        console.log(' Getting AI response from Gemini...');
        
        if (this.currentRequestId !== requestId) {
            throw new Error('Request interrupted');
        }
        
        let contextMessages = '';
        if (this.conversationHistory.length > 1) {
            const recentHistory = this.conversationHistory.slice(-4);
            contextMessages = '\n\nRECENT CONVERSATION:\n' + 
                recentHistory.map(msg => `${msg.role}: ${msg.content}`).join('\n');
        }

        const prompt = `You are Rev, the AI voice assistant for Revolt Motors.

INSTRUCTIONS:
- Keep responses conversational and under 2 sentences for quick interruption
- Be helpful and natural like a knowledgeable friend
- Focus on Revolt Motors and electric mobility
- NEVER use phrases: "Hey there", "Let's go electric", "The future is electric"
- Be direct and informative without repetitive catchphrases

${REVOLT_KNOWLEDGE_BASE}

${contextMessages}

USER: "${userText}"

Rev:`;

        try {
            const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${GEMINI_API_KEY}`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    contents: [{
                        parts: [{
                            text: prompt
                        }]
                    }],
                    generationConfig: {
                        temperature: 0.7,
                        topK: 40,
                        topP: 0.95,
                        maxOutputTokens: 80, 
                        candidateCount: 1
                    }
                })
            });

            if (this.currentRequestId !== requestId) {
                throw new Error('Request interrupted during API call');
            }

            const data = await response.json();
            
            if (response.ok && data.candidates && data.candidates[0] && data.candidates[0].content) {
                const aiResponse = data.candidates[0].content.parts[0].text.trim();
                const cleanResponse = this.cleanResponse(aiResponse);
                
                console.log(' AI Response:', cleanResponse.substring(0, 50) + '...');
                return cleanResponse;
            } else {
                console.error(' Gemini API error:', data);
                throw new Error('Gemini API failed');
            }
        } catch (error) {
            console.error(' Gemini API call failed:', error);
            throw error;
        }
    }

    cleanResponse(response) {
        const annoyingPhrases = [
            'Hey there!', 'Hey there,', 'Let\'s go electric!', 'Ready to go electric?',
            'The future is electric!', 'Join the electric revolution!', 'Welcome to the electric future!'
        ];

        let cleanedResponse = response;
        annoyingPhrases.forEach(phrase => {
            cleanedResponse = cleanedResponse.replace(new RegExp(phrase, 'gi'), '');
        });

        cleanedResponse = cleanedResponse.replace(/\s+/g, ' ').trim();
        
        if (cleanedResponse.length > 0) {
            cleanedResponse = cleanedResponse.charAt(0).toUpperCase() + cleanedResponse.slice(1);
        }

        return cleanedResponse;
    }

    getBasicFallback(userText) {
        console.log(' Using fallback response');
        
        const input = userText.toLowerCase();
        
        if (input.includes('hello') || input.includes('hi')) {
            return "I'm Rev, your Revolt Motors assistant. What would you like to know about our electric motorcycles?";
        }
        
        if (input.includes('price') || input.includes('cost')) {
            return "Our RV1+ starts at ₹1,04,990 with great financing options. For RV400 pricing, visit our showrooms.";
        }
        
        if (input.includes('range') || input.includes('distance')) {
            return "RV400 offers 150km range, RV1+ provides 100+ km range. Perfect for daily commuting with zero emissions.";
        }
        
        return "I can help with questions about our RV400 and RV1+ motorcycles, pricing, features, or showrooms. What interests you?";
    }

    async generateResponse(text, requestId) {
        console.log(' Generating response for request:', requestId);
        
        if (this.currentRequestId !== requestId) {
            console.log(' Request outdated, not responding');
            return;
        }
        
        try {
            this.sendToClient({
                type: 'text',
                data: text
            });

            this.sendToClient({
                type: 'speak',
                text: text
            });

            setTimeout(() => {
                if (this.currentRequestId === requestId) {
                    this.sendToClient({
                        type: 'turnComplete'
                    });
                    this.isProcessing = false;
                }
            }, 500);

        } catch (error) {
            console.error(' Error generating response:', error);
        }
    }

    sendToClient(message) {
        if (this.clientWs && this.clientWs.readyState === WebSocket.OPEN) {
            this.clientWs.send(JSON.stringify(message));
        }
    }

    close() {
        console.log('🔌 Interruptible AI session closed');
        this.isProcessing = false;
        this.currentRequestId = null;
    }
}

clientWss.on('connection', (ws) => {
    const sessionId = Date.now().toString();
    console.log(`🔌 Client connected: ${sessionId}`);

    const session = new InterruptibleAISession(ws);
    clientSessions.set(sessionId, session);

    ws.on('message', (data) => {
        try {
            const message = JSON.parse(data.toString());
            
            switch (message.type) {
                case 'text':
                    const requestId = Date.now();
                    session.processTextInput(message.data, requestId);
                    break;
                    
                case 'interrupt':
                    console.log(' Received interrupt signal from client');
                    session.handleInterruption();
                    break;
                    
                default:
                    console.log(' Unknown message type:', message.type);
            }
        } catch (error) {
            console.error(' Error handling client message:', error);
        }
    });

    ws.on('close', () => {
        console.log(`🔌 Client disconnected: ${sessionId}`);
        session.close();
        clientSessions.delete(sessionId);
    });

    ws.on('error', (error) => {
        console.error(` Client error ${sessionId}:`, error);
    });
});

app.get('/health', (req, res) => {
    res.json({ 
        status: 'OK', 
        timestamp: new Date().toISOString(),
        sessions: clientSessions.size,
        features: ['AI responses', 'Natural interruption', 'Context memory']
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`
 Revolt Motors INTERRUPTIBLE AI Voice Assistant Started!
   
   Port: ${PORT}
   Features: Natural conversation with interruption support
   
    Open: http://localhost:${PORT}
     Made for Revolt Motors
`);
});

process.on('SIGINT', () => {
    console.log('\n Shutting down...');
    clientSessions.forEach(session => session.close());
    server.close(() => {
        console.log(' Server shutdown complete');
        process.exit(0);
    });
});
