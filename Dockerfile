FROM golang:1.26.12 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -o /rlapi ./cmd/server

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /rlapi /rlapi
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["/rlapi"]
